import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminIntermissionSchema } from '@/lib/validation';
import { DEFAULT_PASS_CONFIG } from '@/lib/pass-engine';
import {
  freezeYellowTimersOnPause,
  resumeYellowTimersFromPause,
} from '@/lib/yellow-zone-service';
import {
  freezeAllLivenessTimers,
  resumeAllLivenessTimers,
} from '@/lib/liveness-watchdog';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type { GameStatePublic, IntermissionState, PassConfig, PlayerAdminDoc } from '@/types/game';

/**
 * Gyanmandir Auditorium Intermission Safe-House Controller (`START` | `UPDATE` | `END`).
 * Uses `phase: 'PAUSED'` + `pauseMode: 'INTERMISSION'` so every existing pause guard
 * (tags, Red/Safe Zones, Yellow Zone, 5-min Liveness Watchdog) halts automatically!
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminIntermissionSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid intermission command.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const { action, durationMinutes, resumeAtMs, actLabel, venueLabel, openPassDesk, closePassDeskOnEnd } =
    parsed.data;

  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };

  if (action === 'START') {
    const completedRound = gs.currentRoundNumber ?? 1;
    const nextRound = completedRound + 1;
    const targetResumeAt =
      resumeAtMs !== undefined
        ? resumeAtMs
        : nowMs + (durationMinutes ?? 45) * 60 * 1000;

    const intermissionState: IntermissionState = {
      active: true,
      title: 'SAFE HOUSE // INTERMISSION',
      venueLabel: venueLabel || passConfig.passVenueLabel || 'Gyanmandir Auditorium',
      actLabel: actLabel || 'FIELD RATIONS // FOYER',
      resumeAtMs: targetResumeAt,
      completedRoundNumber: completedRound,
      nextRoundNumber: nextRound,
      startedAtMs: nowMs,
      stagedLoopReady: false,
      stagedSurvivorCount: null,
    };

    const nextPassConfig: PassConfig = {
      ...passConfig,
      ...(openPassDesk !== false ? { passRedemptionOpen: true } : {}),
    };

    await gameStateRef().set(
      {
        phase: 'PAUSED',
        previousPhase: gs.phase === 'PAUSED' ? gs.previousPhase ?? 'OPEN_HUNT' : gs.phase,
        pauseMode: 'INTERMISSION',
        intermissionState,
        passConfig: nextPassConfig,
        activeWave: null,
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    invalidateCache(CACHE_KEYS.GAME_STATE);

    // Freeze Yellow Zone & Liveness timers cleanly
    await Promise.all([
      freezeYellowTimersOnPause(nowMs).catch(() => undefined),
      freezeAllLivenessTimers(nowMs).catch(() => undefined),
    ]);

    await addPublicEvent(
      {
        type: 'PHASE_CHANGE',
        message: `INTERMISSION ACTIVE — Safe House open at ${intermissionState.venueLabel}. All tags & timers paused.`,
        attributionState: gs.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'INTERMISSION_STARTED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { completedRound, nextRound, venueLabel: intermissionState.venueLabel, openPassDesk },
    });

    return NextResponse.json({
      ok: true,
      intermissionState,
      passConfig: nextPassConfig,
      message: `Intermission active at ${intermissionState.venueLabel}. Pass desk ${nextPassConfig.passRedemptionOpen ? 'OPEN' : 'unchanged'}.`,
    });
  }

  if (action === 'UPDATE') {
    if (gs.pauseMode !== 'INTERMISSION' || !gs.intermissionState) {
      return NextResponse.json({ error: 'Intermission is not currently active.' }, { status: 409 });
    }
    const nextState: IntermissionState = {
      ...gs.intermissionState,
      ...(actLabel ? { actLabel } : {}),
      ...(venueLabel ? { venueLabel } : {}),
      ...(resumeAtMs !== undefined
        ? { resumeAtMs }
        : durationMinutes !== undefined
          ? { resumeAtMs: nowMs + durationMinutes * 60 * 1000 }
          : {}),
    };
    await gameStateRef().set(
      { intermissionState: nextState, serverTimeMs: nowMs, updatedAtMs: nowMs },
      { merge: true }
    );
    invalidateCache(CACHE_KEYS.GAME_STATE);
    return NextResponse.json({ ok: true, intermissionState: nextState });
  }

  // END -> Dispatch Round 2!
  const nextRound = gs.intermissionState?.nextRoundNumber ?? (gs.currentRoundNumber ?? 1) + 1;
  const hadStagedLoop = Boolean(gs.intermissionState?.stagedLoopReady);
  const sectorMap = await getSectorMap();
  const nextPassConfig: PassConfig = {
    ...passConfig,
    ...(closePassDeskOnEnd ? { passRedemptionOpen: false } : {}),
  };

  let promotedCount = 0;
  let nextLoopVersion = gs.loopVersion ?? 1;

  if (hadStagedLoop) {
    const aliveSnap = await db.collection('players_admin').where('status', '==', 'ALIVE').get();
    const alivePlayers = aliveSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const byId = new Map<string, PlayerAdminDoc>();

    // Promote pendingRoundTargetId -> targetId & pendingRoundHunterId -> hunterId
    const promotedDocs: PlayerAdminDoc[] = alivePlayers.map((p) => {
      const nextP: PlayerAdminDoc = {
        ...p,
        targetId: p.pendingRoundTargetId ?? p.targetId,
        hunterId: p.pendingRoundHunterId ?? p.hunterId,
        pendingRoundTargetId: null,
        pendingRoundHunterId: null,
        isPingExposed: false,
        exposedAtMs: null,
        updatedAtMs: nowMs,
      };
      byId.set(nextP.playerId, nextP);
      return nextP;
    });

    nextLoopVersion += 1;
    const nextGs: GameStatePublic = {
      ...gs,
      phase: 'OPEN_HUNT',
      pauseMode: null,
      intermissionState: null,
      passConfig: nextPassConfig,
      currentRoundNumber: nextRound,
      loopVersion: nextLoopVersion,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    };

    let batch = db.batch();
    let ops = 0;
    for (const p of promotedDocs) {
      batch.set(
        db.collection('players_admin').doc(p.playerId),
        {
          targetId: p.targetId,
          hunterId: p.hunterId,
          pendingRoundTargetId: null,
          pendingRoundHunterId: null,
          isPingExposed: false,
          exposedAtMs: null,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      ops++;
      if (p.uid) {
        const targetDoc = p.targetId ? byId.get(p.targetId) ?? null : null;
        const priv = composePlayerPrivateDoc({
          player: p,
          target: targetDoc,
          hunterNameForReveal: null,
          sectorMap,
          gameState: nextGs,
          nowMs,
        });
        priv.hunterViewTargetHold = false;
        batch.set(db.collection('players_private').doc(p.uid), priv);
        ops++;
      }
      promotedCount++;
      if (ops >= 380) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
    if (ops > 0) await batch.commit();
  }

  await gameStateRef().set(
    {
      phase: 'OPEN_HUNT',
      previousPhase: null,
      pauseMode: null,
      intermissionState: null,
      passConfig: nextPassConfig,
      currentRoundNumber: nextRound,
      loopVersion: nextLoopVersion,
      phaseStartedAtMs: nowMs,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  invalidateCache(CACHE_KEYS.GAME_STATE);

  await Promise.all([
    resumeYellowTimersFromPause(nowMs).catch(() => undefined),
    resumeAllLivenessTimers(nowMs).catch(() => undefined),
  ]);

  await addPublicEvent(
    {
      type: 'PHASE_CHANGE',
      message: `ROUND ${nextRound} DISPATCHED — ${hadStagedLoop ? 'Fresh contracts unlocked.' : 'Hunt resumed.'} Exit the auditorium safely!`,
      attributionState: gs.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'ROUND_2_DISPATCH_STARTED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { nextRound, hadStagedLoop, promotedCount, loopVersion: nextLoopVersion },
  });

  return NextResponse.json({
    ok: true,
    nextRound,
    promotedCount,
    loopVersion: nextLoopVersion,
    message: hadStagedLoop
      ? `Round ${nextRound} LIVE — unlocked fresh contracts for ${promotedCount} survivor(s)!`
      : `Round ${nextRound} LIVE — hunt resumed with 90s liveness grace.`,
  });
}
