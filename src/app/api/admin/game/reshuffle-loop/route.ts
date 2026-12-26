import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminReshuffleLoopSchema } from '@/lib/validation';
import { buildFreshReshuffledCycle, verifySingleCycle } from '@/lib/loop-reshuffle';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type { GameStatePublic, PlayerAdminDoc } from '@/types/game';

/**
 * Staged Round 2 Loop Reshuffle (`POST /api/admin/game/reshuffle-loop`).
 * Strictly requires `phase === 'PAUSED'` & `aliveCount >= 3`.
 * Preserves ALL Round 1 stats, strikes, awards telemetry, and pass redemptions.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let commitMode: 'STAGE_FOR_DISPATCH' | 'APPLY_NOW' | undefined;
  const contentLength = Number(req.headers.get('content-length') || '0');
  if (contentLength > 0) {
    const bodyRes = await readBoundedJson(req);
    if (!bodyRes.ok) return bodyRes.response;
    const parsed = adminReshuffleLoopSchema.safeParse(bodyRes.body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid reshuffle payload.' },
        { status: 400 }
      );
    }
    commitMode = parsed.data.commitMode;
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getOrInitGameState();

  if (gs.phase !== 'PAUSED') {
    return NextResponse.json(
      {
        error: 'Pause the round (or enter Intermission) before reshuffling the loop.',
        code: 'MUST_PAUSE_BEFORE_RESHUFFLE',
      },
      { status: 409 }
    );
  }

  const mode =
    commitMode ?? (gs.pauseMode === 'INTERMISSION' ? 'STAGE_FOR_DISPATCH' : 'APPLY_NOW');

  // Query ONLY alive survivors
  const aliveSnap = await db.collection('players_admin').where('status', '==', 'ALIVE').get();
  const survivors = aliveSnap.docs.map((d) => d.data() as PlayerAdminDoc);

  if (survivors.length < 3) {
    return NextResponse.json(
      {
        error: 'Final 2 survivors go straight to FINALE_1V1.',
        code: 'TOO_FEW_SURVIVORS',
      },
      { status: 409 }
    );
  }

  const { assignments, repeatEdgesCount } = buildFreshReshuffledCycle(
    survivors.map((s) => ({ id: s.playerId, previousTargetId: s.targetId }))
  );
  const check = verifySingleCycle(assignments);
  if (!check.valid) {
    return NextResponse.json({ error: check.reason || 'Cycle verification failed.' }, { status: 500 });
  }

  const assignById = new Map(assignments.map((a) => [a.playerId, a]));
  const nextLoopVersion = (gs.loopVersion ?? 1) + 1;
  const stagedForDispatch = mode === 'STAGE_FOR_DISPATCH';

  let batch = db.batch();
  let ops = 0;

  if (stagedForDispatch) {
    for (const s of survivors) {
      const a = assignById.get(s.playerId)!;
      batch.set(
        db.collection('players_admin').doc(s.playerId),
        {
          pendingRoundTargetId: a.targetId,
          pendingRoundHunterId: a.hunterId,
          isPingExposed: false,
          exposedAtMs: null,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      ops++;
      if (s.uid) {
        // Mask target immediately so nobody can spy their Round 2 contract during disco/break!
        batch.set(
          db.collection('players_private').doc(s.uid),
          {
            isSelfPingExposed: false,
            hunterViewTargetHold: false,
            target: {
              displayName: 'ROUND 2 CONTRACT SEALED',
              publicCode: 'SEALED',
              branch: '',
              year: '',
              avatarInitials: 'R2',
              badgeNumber: 0,
              lastKnownPing: null,
              sealed: true,
              sealedLabel: 'NEW ROUND 2 CONTRACT SEALED — UNLOCKS AT DISPATCH',
            },
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        ops++;
      }
      if (ops >= 380) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
    if (ops > 0) await batch.commit();

    const nextIntermission = gs.intermissionState
      ? {
          ...gs.intermissionState,
          stagedLoopReady: true,
          stagedSurvivorCount: survivors.length,
        }
      : {
          active: true,
          title: 'SAFE HOUSE // INTERMISSION',
          venueLabel: gs.passConfig?.passVenueLabel || 'Gyanmandir Auditorium',
          actLabel: 'ROUND 2 BIB CHECK',
          resumeAtMs: null,
          completedRoundNumber: gs.currentRoundNumber ?? 1,
          nextRoundNumber: (gs.currentRoundNumber ?? 1) + 1,
          startedAtMs: nowMs,
          stagedLoopReady: true,
          stagedSurvivorCount: survivors.length,
        };

    await gameStateRef().set(
      {
        intermissionState: nextIntermission,
        loopVersion: nextLoopVersion,
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
  } else {
    // APPLY_NOW
    const sectorMap = await getSectorMap();
    const byId = new Map<string, PlayerAdminDoc>();
    const updatedList: PlayerAdminDoc[] = survivors.map((s) => {
      const a = assignById.get(s.playerId)!;
      const nextP: PlayerAdminDoc = {
        ...s,
        targetId: a.targetId,
        hunterId: a.hunterId,
        pendingRoundTargetId: null,
        pendingRoundHunterId: null,
        isPingExposed: false,
        exposedAtMs: null,
        updatedAtMs: nowMs,
      };
      byId.set(nextP.playerId, nextP);
      return nextP;
    });
    const nextGs: GameStatePublic = { ...gs, loopVersion: nextLoopVersion };

    for (const p of updatedList) {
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
      if (ops >= 380) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
    if (ops > 0) await batch.commit();

    await gameStateRef().set(
      { loopVersion: nextLoopVersion, serverTimeMs: nowMs, updatedAtMs: nowMs },
      { merge: true }
    );
  }

  invalidateCache(CACHE_KEYS.GAME_STATE);

  await writeAuditLog({
    action: 'ROUND_2_LOOP_RESHUFFLED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: {
      survivorCount: survivors.length,
      repeatEdgesCount,
      commitMode: mode,
      loopVersion: nextLoopVersion,
    },
  });

  return NextResponse.json({
    ok: true,
    survivorCount: survivors.length,
    repeatEdgesCount,
    loopVersion: nextLoopVersion,
    stagedForDispatch,
    message: stagedForDispatch
      ? `Round 2 loop staged for ${survivors.length} survivors (${repeatEdgesCount} repeats). Contracts stay sealed until Dispatch.`
      : `Round 2 loop applied live for ${survivors.length} survivors (${repeatEdgesCount} repeats).`,
  });
}
