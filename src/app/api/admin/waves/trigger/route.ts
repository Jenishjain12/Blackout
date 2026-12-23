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
    const endsAtMs = nowMs + parsed.data.durationMinutes * 60 * 1000;
    const instructions =
      parsed.data.instructions?.trim() ||
      'Scan any outdoor BLACKOUT Checkpoint QR poster before the countdown hits 00:00 or your broad sector will be pinged to your hunter.';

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
      startedAtMs: nowMs,
      endsAtMs,
      closedAtMs: null,
      status: 'ACTIVE',
      instructions,
      requireRotatingCode: verificationMode === 'PIN_REQUIRED',
      verificationMode,
      pinRotationSeconds,
      isRapidPulse,
      requiredCheckpointsCount: 1,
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
          startedAtMs: nowMs,
          endsAtMs,
          instructions,
          requireRotatingCode: verificationMode === 'PIN_REQUIRED',
          verificationMode,
          pinRotationSeconds,
          isRapidPulse,
          checkedInCount: 0,
          totalActiveAtStart,
          exposedCount: 0,
        },
        ...(isRapidPulse && state.pulseIntervalMinutes
          ? { nextPulseAtMs: nowMs + state.pulseIntervalMinutes * 60 * 1000 }
          : {}),
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    await batch.commit();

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

    await addPublicEvent(
      {
        type: 'WAVE_START',
        waveNumber,
        message: `BLACKOUT WAVE ${waveNumber} ACTIVE — ${parsed.data.durationMinutes}m to scan an outdoor Checkpoint QR.`,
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
        durationMinutes: parsed.data.durationMinutes,
        requireRotatingCode: parsed.data.requireRotatingCode,
        totalActiveAtStart,
      },
    });

    return NextResponse.json({
      ok: true,
      wave: waveDoc,
      message: `Blackout Wave ${waveNumber} launched (${parsed.data.durationMinutes}m).`,
    });
  } catch (err) {
    console.error('[api/admin/waves/trigger]', err);
    return NextResponse.json({ error: 'Failed to launch Blackout Wave.' }, { status: 500 });
  }
}
