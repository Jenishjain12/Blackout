import crypto from 'node:crypto';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  buildLeaderboard,
  computeWinners,
  planLateJoinSplice,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type {
  DualFinalistViolationMode,
  GameStatePublic,
  PlayerAdminDoc,
} from '@/types/game';

/**
 * Deduplicates `SAFE_ZONE_LOW_ACCURACY_REVIEW` anomaly alerts per player per 2-minute window
 * so noisy indoor GPS fixes never flood Firestore write quota.
 */
export async function recordDeduplicatedSafeZoneLowAccAlert(input: {
  playerId: string;
  playerName: string;
  zoneId: string;
  zoneName: string;
  accuracyMeters: number;
  nowMs?: number;
}): Promise<boolean> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const bucket = Math.floor(nowMs / 120_000); // 2-minute window
  const dedupeRef = db
    .collection('rate_limits')
    .doc(`sz_lowacc_${input.playerId}_${bucket}`);

  const alreadySent = await db.runTransaction(async (tx) => {
    const snap = await tx.get(dedupeRef);
    if (snap.exists) return true;
    tx.set(dedupeRef, {
      bucketKey: dedupeRef.id,
      routeKey: 'sz_lowacc_dedupe',
      count: 1,
      windowStartMs: nowMs,
      expiresAtMs: nowMs + 120_000,
      updatedAtMs: nowMs,
    });
    return false;
  });

  if (alreadySent) return false;

  await recordAnomalyAlert({
    type: 'SAFE_ZONE_LOW_ACCURACY_REVIEW',
    severity: 'MEDIUM',
    summary: `${input.playerName} had a low-accuracy fix (±${Math.round(input.accuracyMeters)}m) inside Safe Zone "${input.zoneName}" — skipped auto-elimination.`,
    playerIds: [input.playerId],
    playerNames: [input.playerName],
    metadata: {
      zoneId: input.zoneId,
      zoneName: input.zoneName,
      accuracyMeters: Math.round(input.accuracyMeters),
    },
  }, nowMs);
  return true;
}

/**
 * Atomically eliminates a single ALIVE player for entering an enforced SAFE_ZONE.
 * Calls `planPlayerRemovalBridge`, awards 0 tag points, notifies former hunter cleanly
 * (no raw coords leaked!), writes sanitized `public_events`, and logs immutable `audit_log`.
 * MUST be invoked sequentially when processing Wave Reveal batches!
 */
export async function eliminateForSafeZone(input: {
  playerId: string;
  zoneId: string;
  zoneName: string;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  triggerSource: 'LIVE_PING' | 'WAVE_REVEAL' | 'ADMIN_MANUAL';
  actorRole: 'SYSTEM' | 'ADMIN';
  actorId: string;
  actorLabel: string;
  reasonNote?: string;
  nowMs?: number;
}): Promise<{ ok: boolean; displayName?: string; gameEnded?: boolean; newPhase?: string }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();

  const txOut = await db.runTransaction(async (tx) => {
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    if (!gsSnap.exists) return null;
    const gs = gsSnap.data() as GameStatePublic;

    const targetRef = db.collection('players_admin').doc(input.playerId);
    const tSnap = await tx.get(targetRef);
    if (!tSnap.exists) return null;
    const target = tSnap.data() as PlayerAdminDoc;
    if (target.status !== 'ALIVE') return null;

    const allSnap = await tx.get(db.collection('players_admin'));
    const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const aliveCount = allPlayers.filter((p) => p.status === 'ALIVE').length;

    const bridge = planPlayerRemovalBridge(target, aliveCount, gs.phase);

    let prevDoc: PlayerAdminDoc | null = null;
    let nextDoc: PlayerAdminDoc | null = null;
    if (bridge.prevId) {
      const ps = await tx.get(db.collection('players_admin').doc(bridge.prevId));
      if (ps.exists) prevDoc = ps.data() as PlayerAdminDoc;
    }
    if (bridge.nextId && bridge.nextId !== bridge.prevId) {
      const ns = await tx.get(db.collection('players_admin').doc(bridge.nextId));
      if (ns.exists) nextDoc = ns.data() as PlayerAdminDoc;
    }

    const updatedTarget: PlayerAdminDoc = {
      ...target,
      status: 'DISQUALIFIED',
      isRestricted: false,
      restriction: null,
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      consecutiveSafeZoneViolationHits: 0,
      eliminatedAtMs: nowMs,
      eliminatedByName: 'Eliminated — Safe Zone Entry',
      eliminationMethod: 'SAFE_ZONE_VIOLATION',
      eliminationZoneId: input.zoneId,
      eliminationZoneName: input.zoneName,
      eliminationAccuracyMeters: input.accuracyMeters,
      updatedAtMs: nowMs,
    };
    tx.set(targetRef, updatedTarget);

    let updatedPrev: PlayerAdminDoc | null = null;
    let updatedNext: PlayerAdminDoc | null = null;
    if (prevDoc) {
      updatedPrev = {
        ...prevDoc,
        targetId: bridge.prevNewTargetId,
        hunterId: bridge.gameEnded ? null : prevDoc.hunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedPrev.playerId), updatedPrev);
    }
    if (nextDoc) {
      updatedNext = {
        ...nextDoc,
        hunterId: bridge.nextNewHunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedNext.playerId), updatedNext);
    }

    const nextAll = allPlayers.map((p) => {
      if (p.playerId === updatedTarget.playerId) return updatedTarget;
      if (updatedPrev && p.playerId === updatedPrev.playerId) return updatedPrev;
      if (updatedNext && p.playerId === updatedNext.playerId) return updatedNext;
      return p;
    });

    const winners = computeWinners(nextAll);
    const leaderboard = buildLeaderboard(nextAll, gs.showLeaderboardNames, 10);
    const gsPatch: Partial<GameStatePublic> = {
      aliveCount: bridge.newAliveCount,
      totalEliminations: (gs.totalEliminations ?? 0) + 1,
      phase: bridge.newPhase,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      ...(bridge.gameEnded
        ? {
            gameEndedAtMs: nowMs,
            phaseStartedAtMs: nowMs,
            phaseEndsAtMs: null,
            winnerPlayerId: winners.winnerPlayerId,
            winnerDisplayName: winners.winnerDisplayName,
          }
        : {}),
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    };
    tx.set(gsRef, gsPatch, { merge: true });

    const merged = { ...gs, ...gsPatch } as GameStatePublic;
    if (updatedTarget.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedTarget,
          target: null,
          hunterNameForReveal: null,
          sectorMap,
          gameState: merged,
          nowMs,
        }),
        updatedTarget.uid
      );
    }

    // Update former hunter with inherited target + non-leaking notice (zero raw coords!)
    if (updatedPrev?.uid) {
      const nextT =
        updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId
          ? updatedNext
          : null;
      const priv = composePlayerPrivateDoc({
        player: updatedPrev,
        target: nextT,
        hunterNameForReveal: null,
        sectorMap,
        gameState: merged,
        nowMs,
      });
      priv.hunterViewTargetHold = false;
      priv.targetEliminatedNotice = bridge.gameEnded
        ? 'Final opponent eliminated (Zone Violation) — Round concluded!'
        : 'Previous target was eliminated (Zone Violation) — new contract assigned.';
      writePrivatePlayerInTx(tx, priv, updatedPrev.uid);
    }

    return {
      displayName: target.displayName,
      attributionMode: gs.attributionMode,
      gameEnded: bridge.gameEnded,
      newPhase: bridge.newPhase,
    };
  });

  if (!txOut) return { ok: false };

  const publicMsg =
    txOut.attributionMode === 'FULL'
      ? `${txOut.displayName} eliminated — Safe Zone Violation (${input.zoneName})`
      : 'A player was eliminated in a Safe Zone';

  await addPublicEvent(
    {
      type: 'DISQUALIFICATION',
      message: publicMsg,
      attributionState: txOut.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'SAFE_ZONE_ELIMINATION',
    actorRole: input.actorRole,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: input.playerId,
    metadata: {
      zoneId: input.zoneId,
      zoneName: input.zoneName,
      lat: input.lat,
      lng: input.lng,
      accuracyMeters: input.accuracyMeters,
      triggerSource: input.triggerSource,
      reasonNote: input.reasonNote ?? null,
      gameEnded: txOut.gameEnded,
    },
  });

  return {
    ok: true,
    displayName: txOut.displayName,
    gameEnded: txOut.gameEnded,
    newPhase: txOut.newPhase,
  };
}

/**
 * Handles the FINALE_1V1 simultaneous dual Safe Zone violation edge case so the
 * game NEVER silently ends with 0 winners or crashes.
 */
export async function handleDualFinalistZoneViolation(input: {
  finalists: Array<{ playerId: string; displayName: string; zoneName: string }>;
  mode: DualFinalistViolationMode;
  actorId: string;
  actorLabel: string;
  nowMs?: number;
}): Promise<{ outcome: 'ADMIN_REVIEW' | 'TIEBREAKER'; winnerName?: string | null }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();

  if (input.mode === 'ADMIN_REVIEW') {
    await gameStateRef().set(
      {
        phase: 'PAUSED',
        previousPhase: 'FINALE_1V1',
        announcement: {
          id: crypto.randomUUID(),
          text: 'HOLD — Both finalists triggered Safe Zone alerts simultaneously. Coordinator review active.',
          level: 'CRITICAL',
          createdAtMs: nowMs,
        },
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    await recordAnomalyAlert({
      type: 'DUAL_FINALIST_ZONE_VIOLATION',
      severity: 'CRITICAL',
      summary: `Both FINALE_1V1 finalists (${input.finalists.map((f) => f.displayName).join(' & ')}) triggered Safe Zone violations in the same reveal sweep.`,
      playerIds: input.finalists.map((f) => f.playerId),
      playerNames: input.finalists.map((f) => f.displayName),
      metadata: { zones: input.finalists.map((f) => f.zoneName) },
    }, nowMs);
    return { outcome: 'ADMIN_REVIEW' };
  }

  // Deterministic TIEBREAKER using computeWinners() across the two finalists
  const allSnap = await db.collection('players_admin').get();
  const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const finalistIds = new Set(input.finalists.map((f) => f.playerId));
  const survivors = allPlayers.filter((p) => finalistIds.has(p.playerId));
  const sorted = [...survivors].sort((a, b) => {
    if (b.tagsCount !== a.tagsCount) return b.tagsCount - a.tagsCount;
    return (a.lastTagAtMs ?? Infinity) - (b.lastTagAtMs ?? Infinity);
  });
  const champ = sorted[0];
  const loser = sorted[1];

  if (loser) {
    await eliminateForSafeZone({
      playerId: loser.playerId,
      zoneId: 'DUAL_FINALIST_TIEBREAKER',
      zoneName: input.finalists.find((f) => f.playerId === loser.playerId)?.zoneName || 'Safe Zone',
      lat: null,
      lng: null,
      accuracyMeters: null,
      triggerSource: 'WAVE_REVEAL',
      actorRole: 'SYSTEM',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      reasonNote: 'Dual finalist Safe Zone tiebreaker resolution.',
      nowMs,
    });
  }

  return { outcome: 'TIEBREAKER', winnerName: champ?.displayName ?? null };
}

/**
 * 1-tap Admin Undo / Restore (`restorePlayerIntoLoop`):
 * Re-splices a wrongfully eliminated player (SAFE_ZONE_VIOLATION / RED_ZONE_ELIMINATION)
 * back into the active Hamiltonian loop while preserving their `tagsCount` and `checkedInAtMs`.
 */
export async function restorePlayerIntoLoop(input: {
  playerId: string;
  actorId: string;
  actorLabel: string;
  note?: string;
  resolveDisputeId?: string;
  nowMs?: number;
}): Promise<{ ok: boolean; httpStatus?: number; error?: string; displayName?: string }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();

  const res = await db.runTransaction(async (tx) => {
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    if (!gsSnap.exists) return { ok: false, httpStatus: 404, error: 'Game not initialized.' };
    const gs = gsSnap.data() as GameStatePublic;

    if (gs.phase === 'ENDED') {
      return {
        ok: false,
        httpStatus: 409,
        error: 'Game has already ended — reopen round before restoring a player.',
      };
    }

    const targetRef = db.collection('players_admin').doc(input.playerId);
    const tSnap = await tx.get(targetRef);
    if (!tSnap.exists) return { ok: false, httpStatus: 404, error: 'Player not found.' };
    const player = tSnap.data() as PlayerAdminDoc;

    if (player.status === 'ALIVE') {
      return { ok: false, httpStatus: 409, error: 'Player is already ALIVE inside the loop.' };
    }

    const allSnap = await tx.get(db.collection('players_admin'));
    const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const alivePlayers = allPlayers.filter(
      (p) => p.status === 'ALIVE' && p.playerId !== player.playerId && Boolean(p.targetId)
    );

    if (alivePlayers.length === 0) {
      return { ok: false, httpStatus: 409, error: 'No alive anchor players available to splice.' };
    }

    const anchor = alivePlayers[crypto.randomInt(0, alivePlayers.length)];
    const prevTarget = allPlayers.find((p) => p.playerId === anchor.targetId);
    if (!prevTarget) {
      return { ok: false, httpStatus: 409, error: 'Loop anchor target missing.' };
    }

    const splice = planLateJoinSplice(anchor, player.playerId);

    const restored: PlayerAdminDoc = {
      ...player,
      status: 'ALIVE',
      isRestricted: false,
      restriction: null,
      yellowZoneState: null,
      livenessState: 'EXEMPT',
      gpsOffExpiresAtMs: null,
      pendingLivenessReview: false,
      pendingLivenessReason: null,
      livenessExemptUntilMs: nowMs + 120_000, // 120s automatic recovery grace
      livenessExemptReason: 'MARSHAL_DESK',
      livenessExemptGrantedBy: input.actorLabel,
      hunterId: splice.lateJoinerHunterId,
      targetId: splice.lateJoinerTargetId,
      eliminatedAtMs: null,
      eliminatedById: null,
      eliminatedByName: null,
      eliminationMethod: null,
      eliminationZoneId: null,
      eliminationZoneName: null,
      eliminationAccuracyMeters: null,
      consecutiveSafeZoneViolationHits: 0,
      updatedAtMs: nowMs,
    };

    const updatedAnchor: PlayerAdminDoc = {
      ...anchor,
      targetId: splice.anchorNewTargetId,
      updatedAtMs: nowMs,
    };
    const updatedPrevTarget: PlayerAdminDoc = {
      ...prevTarget,
      hunterId: splice.previousTargetNewHunterId,
      updatedAtMs: nowMs,
    };

    tx.set(targetRef, restored);
    tx.set(db.collection('players_admin').doc(updatedAnchor.playerId), updatedAnchor);
    tx.set(db.collection('players_admin').doc(updatedPrevTarget.playerId), updatedPrevTarget);
    tx.set(
      db.collection('player_locations').doc(restored.playerId),
      {
        lastSeenAtMs: nowMs,
        gpsHealth: 'OK',
        lastClientEvent: 'RECOVERED',
        pageHiddenAtMs: null,
        gpsOffStartedAtMs: null,
        gpsOffExpiresAtMs: null,
        offlineTimerFrozenRemainingMs: null,
        gpsOffTimerFrozenRemainingMs: null,
      },
      { merge: true }
    );

    if (input.resolveDisputeId) {
      tx.set(
        db.collection('disputes').doc(input.resolveDisputeId),
        {
          status: 'UPHELD_REVERT',
          resolvedBy: input.actorLabel,
          resolutionNote: input.note || 'Restored to loop after GPS drift review.',
          resolvedAtMs: nowMs,
        },
        { merge: true }
      );
    }

    const nextAll = allPlayers.map((p) => {
      if (p.playerId === restored.playerId) return restored;
      if (p.playerId === updatedAnchor.playerId) return updatedAnchor;
      if (p.playerId === updatedPrevTarget.playerId) return updatedPrevTarget;
      return p;
    });
    const newAliveCount = nextAll.filter((p) => p.status === 'ALIVE').length;
    const leaderboard = buildLeaderboard(nextAll, gs.showLeaderboardNames, 10);
    const winners = computeWinners(nextAll);

    const gsPatch: Partial<GameStatePublic> = {
      aliveCount: newAliveCount,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    };
    tx.set(gsRef, gsPatch, { merge: true });

    const merged = { ...gs, ...gsPatch } as GameStatePublic;
    if (restored.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: restored,
          target: updatedPrevTarget,
          hunterNameForReveal: null,
          sectorMap,
          gameState: merged,
          nowMs,
        }),
        restored.uid
      );
    }
    if (updatedAnchor.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedAnchor,
          target: restored,
          hunterNameForReveal: null,
          sectorMap,
          gameState: merged,
          nowMs,
        }),
        updatedAnchor.uid
      );
    }

    return { ok: true, displayName: restored.displayName };
  });

  if (!res.ok) return res;

  await writeAuditLog({
    action: 'SAFE_ZONE_ELIMINATION_REVERTED',
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: input.playerId,
    metadata: { note: input.note ?? null, resolveDisputeId: input.resolveDisputeId ?? null },
  });

  await addPublicEvent(
    {
      type: 'DISPUTE_REVERT',
      message: 'Event Control restored an operative to the active loop after GPS drift review.',
      attributionState: (await getOrInitGameState()).attributionMode,
    },
    nowMs
  );

  return { ok: true, displayName: res.displayName };
}
