import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyCasterOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { DEFAULT_CASTER_CONFIG } from '@/lib/caster-engine';
import { casterWaveControlSchema } from '@/lib/validation';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type { WaveDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyCasterOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = casterWaveControlSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid wave action.' },
      { status: 400 }
    );
  }

  const state = await getOrInitGameState();
  const cfg = { ...DEFAULT_CASTER_CONFIG, ...(state.casterConfig ?? {}) };
  if (auth.role !== 'ADMIN' && !cfg.casterCanTriggerWaves) {
    return NextResponse.json(
      { error: 'Wave launches are restricted to Event Admin.' },
      { status: 403 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();

  if (parsed.data.action === 'LAUNCH_WAVE') {
    if (state.activeWave?.status === 'ACTIVE') {
      return NextResponse.json(
        { error: `Wave ${state.activeWave.waveNumber} is already live.` },
        { status: 409 }
      );
    }

    const [wavesSnap, aliveSnap] = await Promise.all([
      db.collection('waves').orderBy('waveNumber', 'desc').limit(1).get(),
      db.collection('players_admin').where('status', '==', 'ALIVE').get(),
    ]);
    const waveNumber = wavesSnap.empty
      ? 1
      : ((wavesSnap.docs[0].data() as WaveDoc).waveNumber ?? 0) + 1;
    const endsAtMs = nowMs + parsed.data.durationSeconds * 1000;
    const waveRef = db.collection('waves').doc();
    const instructions =
      'BLACKOUT MANHUNT WAVE — target signals are LIVE on radar until the timer hits 00:00.';

    const waveDoc: WaveDoc = {
      waveId: waveRef.id,
      waveNumber,
      startedAtMs: nowMs,
      endsAtMs,
      closedAtMs: null,
      status: 'ACTIVE',
      instructions,
      requireRotatingCode: false,
      verificationMode: 'STATIC_QR_ONLY',
      pinRotationSeconds: 0,
      requiresCheckpointScan: false,
      isRapidPulse: false,
      requiredCheckpointsCount: 0,
      checkedInPlayerIds: [],
      exposedPlayerIds: [],
      exposedCount: 0,
      totalActiveAtStart: aliveSnap.size,
      checkpoints: [],
    };

    const batch = db.batch();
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
          requireRotatingCode: false,
          verificationMode: 'STATIC_QR_ONLY',
          pinRotationSeconds: 0,
          requiresCheckpointScan: false,
          isRapidPulse: false,
          checkedInCount: 0,
          totalActiveAtStart: aliveSnap.size,
          exposedCount: 0,
        },
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    batch.set(db.collection('cast_state').doc('current'), { lastComputedAtMs: 0 }, { merge: true });
    await batch.commit();
    invalidateCache(CACHE_KEYS.GAME_STATE);

    await addPublicEvent(
      {
        type: 'WAVE_START',
        waveNumber,
        message: `BLACKOUT WAVE ${waveNumber} LIVE (${parsed.data.durationSeconds}s) — Target signals exposed on radar.`,
        attributionState: state.attributionMode,
      },
      nowMs
    );
    await writeAuditLog({
      action: 'CASTER_WAVE_LAUNCHED',
      actorRole: auth.role,
      actorId: auth.actorId,
      actorLabel: auth.actorLabel,
      metadata: { waveNumber, durationSeconds: parsed.data.durationSeconds },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, waveNumber, endsAtMs });
  }

  // END_WAVE
  if (!state.activeWave || state.activeWave.status !== 'ACTIVE') {
    return NextResponse.json({ error: 'No active wave to end.' }, { status: 409 });
  }

  const waveRef = db.collection('waves').doc(state.activeWave.waveId);
  const batch = db.batch();
  batch.set(waveRef, { status: 'CLOSED', closedAtMs: nowMs }, { merge: true });
  batch.set(
    gameStateRef(),
    {
      activeWave: { ...state.activeWave, status: 'CLOSED' },
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  batch.set(db.collection('cast_state').doc('current'), { lastComputedAtMs: 0 }, { merge: true });
  await batch.commit();
  invalidateCache(CACHE_KEYS.GAME_STATE);

  await addPublicEvent(
    {
      type: 'WAVE_END',
      waveNumber: state.activeWave.waveNumber,
      message: `BLACKOUT WAVE ${state.activeWave.waveNumber} ENDED — Signals dark.`,
      attributionState: state.attributionMode,
    },
    nowMs
  );
  await writeAuditLog({
    action: 'CASTER_WAVE_ENDED',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    metadata: { waveNumber: state.activeWave.waveNumber },
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, closedWaveNumber: state.activeWave.waveNumber });
}
