import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminTriggerWaveSchema } from '@/lib/validation';
import { DEFAULT_PIN_ROTATION_SECONDS } from '@/lib/constants';
import { generateRotatingWaveCode } from '@/lib/game-engine';
import {
  addPublicEvent,
  ensureDefaultSectorsAndCheckpoints,
  gameStateRef,
  getOrInitGameState,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type { CheckpointDoc, PlayerAdminDoc, WaveCheckpointSnapshot, WaveDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminTriggerWaveSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid wave configuration.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  await ensureDefaultSectorsAndCheckpoints();
  const state = await getOrInitGameState();

  if (state.activeWave && state.activeWave.status === 'ACTIVE') {
    return NextResponse.json(
      { error: `Blackout Wave ${state.activeWave.waveNumber} is already active. Close it first.` },
      { status: 409 }
    );
  }

  try {
    const [wavesSnap, aliveSnap, chkSnap] = await Promise.all([
      db.collection('waves').orderBy('waveNumber', 'desc').limit(1).get(),
      db.collection('players_admin').where('status', '==', 'ALIVE').get(),
      db.collection('checkpoints').where('active', '==', true).get(),
    ]);

    const waveNumber = wavesSnap.empty
      ? 1
      : ((wavesSnap.docs[0].data() as WaveDoc).waveNumber ?? 0) + 1;

    const totalActiveAtStart = aliveSnap.size;
    const preRollSec = parsed.data.preRollSeconds ?? 3;
    const preRollMs = Math.max(0, preRollSec) * 1000;
    const startedAtMs = nowMs + preRollMs;
    const durationMs = parsed.data.durationSeconds
      ? parsed.data.durationSeconds * 1000
      : (parsed.data.durationMinutes ?? 3) * 60 * 1000;
    const endsAtMs = startedAtMs + durationMs;
    const requiresCheckpointScan = parsed.data.requiresCheckpointScan !== false;
    const instructions =
      parsed.data.instructions?.trim() ||
      (requiresCheckpointScan
        ? 'Your location is LIVE to your hunter — move smart and scan any outdoor Checkpoint QR before the countdown hits 00:00.'
        : 'BLACKOUT MANHUNT WAVE — target signals are LIVE on radar until the timer hits 00:00. No checkpoint scan required.');

    // Rotate optional 4-char anti-photo pin on all active checkpoints
    const batch = db.batch();
    const checkpointSnapshots: WaveCheckpointSnapshot[] = [];
    for (const d of chkSnap.docs) {
      const c = d.data() as CheckpointDoc;
      const newCode = generateRotatingWaveCode();
      batch.update(d.ref, { rotatingCode: newCode });
      checkpointSnapshots.push({
        checkpointId: c.checkpointId,
        label: c.label,
        sectorId: c.sectorId,
        sectorName: c.sectorName,
        rotatingCode: newCode,
      });
    }

    const verificationMode =
      parsed.data.verificationMode ??
      (parsed.data.requireRotatingCode ? 'PIN_REQUIRED' : 'STATIC_QR_ONLY');
    const pinRotationSeconds =
      parsed.data.pinRotationSeconds !== undefined
        ? parsed.data.pinRotationSeconds
        : verificationMode === 'PIN_REQUIRED'
          ? DEFAULT_PIN_ROTATION_SECONDS
          : 0;
    const isRapidPulse = Boolean(parsed.data.isRapidPulse);

    const waveRef = db.collection('waves').doc();
    const waveDoc: WaveDoc = {
      waveId: waveRef.id,
      waveNumber,
      announcedAtMs: nowMs,
      startedAtMs,
      endsAtMs,
      closedAtMs: null,
      status: 'ACTIVE',
      instructions,
      requireRotatingCode: verificationMode === 'PIN_REQUIRED',
      verificationMode,
      pinRotationSeconds,
      requiresCheckpointScan,
      isRapidPulse,
      requiredCheckpointsCount: requiresCheckpointScan ? 1 : 0,
      checkedInPlayerIds: [],
      exposedPlayerIds: [],
      exposedCount: 0,
      totalActiveAtStart,
      checkpoints: checkpointSnapshots,
    };
    batch.set(waveRef, waveDoc);

    batch.set(
      gameStateRef(),
      {
        activeWave: {
          waveId: waveDoc.waveId,
          waveNumber,
          status: 'ACTIVE',
          announcedAtMs: nowMs,
          startedAtMs,
          endsAtMs,
          instructions,
          requireRotatingCode: verificationMode === 'PIN_REQUIRED',
          verificationMode,
          pinRotationSeconds,
          requiresCheckpointScan,
          isRapidPulse,
          checkedInCount: 0,
          totalActiveAtStart,
          exposedCount: 0,
        },
        ...(parsed.data.nextWaveIntervalMinutes !== undefined
          ? {
              nextWaveScheduledAtMs:
                parsed.data.nextWaveIntervalMinutes > 0
                  ? endsAtMs + parsed.data.nextWaveIntervalMinutes * 60 * 1000
                  : null,
            }
          : {}),
        ...(isRapidPulse && state.pulseIntervalMinutes
          ? { nextPulseAtMs: nowMs + state.pulseIntervalMinutes * 60 * 1000 }
          : {}),
        wavePreRollSeconds: preRollSec,
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    await batch.commit();
    invalidateCache(CACHE_KEYS.GAME_STATE);

    // Also clear stale pings from prior wave so active wave starts fair
    const clearBatch = db.batch();
    for (const d of aliveSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      if (p.isPingExposed) {
        clearBatch.update(d.ref, { isPingExposed: false, exposedAtMs: null, updatedAtMs: nowMs });
        if (p.uid) {
          clearBatch.set(
            db.collection('players_private').doc(p.uid),
            { isSelfPingExposed: false, updatedAtMs: nowMs },
            { merge: true }
          );
        }
      }
    }
    await clearBatch.commit().catch(() => undefined);

    const durationLabel =
      parsed.data.durationSeconds
        ? `${parsed.data.durationSeconds}s`
        : `${parsed.data.durationMinutes ?? 3}m`;

    await addPublicEvent(
      {
        type: 'WAVE_START',
        waveNumber,
        message: requiresCheckpointScan
          ? `BLACKOUT WAVE ${waveNumber} LIVE (${durationLabel}) — Signals exposed & checkpoint scan active.`
          : `BLACKOUT WAVE ${waveNumber} LIVE (${durationLabel}) — Target signals exposed on radar.`,
        attributionState: state.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'WAVE_STARTED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        waveId: waveDoc.waveId,
        waveNumber,
        durationMs,
        requiresCheckpointScan,
        requireRotatingCode: parsed.data.requireRotatingCode,
        totalActiveAtStart,
      },
    });

    return NextResponse.json({
      ok: true,
      wave: waveDoc,
      message: `Blackout Wave ${waveNumber} launched (${durationLabel} • ${requiresCheckpointScan ? 'Radar + Checkpoint' : 'Radar Only'}).`,
    });
  } catch (err) {
    console.error('[api/admin/waves/trigger]', err);
    return NextResponse.json({ error: 'Failed to launch Blackout Wave.' }, { status: 500 });
  }
}
