import { getAdminDb } from '@/lib/firebase-admin';
import {
  DEFAULT_GPS_SETTINGS,
  TAG_ALLOWED_PHASES,
} from '@/lib/constants';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import { handleDualFinalistZoneViolation } from '@/lib/safe-zone-service';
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
  GameStatePublic,
  GpsSettingsDoc,
  PlayerAdminDoc,
} from '@/types/game';

/**
 * Eliminates a single ALIVE player whose outer YELLOW_ZONE countdown expired.
 * Always executes via `planPlayerRemovalBridge` inside a Firestore transaction,
 * awards 0 tag points, clears `yellowZoneState`, and notifies former hunter cleanly.
 */
export async function eliminateForYellowTimeout(input: {
  playerId: string;
  zoneId: string;
  zoneName: string;
  accuracyMeters: number | null;
  triggerSource: 'LIVE_PING' | 'SWEEP' | 'WAVE_REVEAL';
  actorRole?: 'SYSTEM' | 'ADMIN';
  actorId?: string;
  actorLabel?: string;
  nowMs?: number;
}): Promise<{ ok: boolean; displayName?: string; gameEnded?: boolean }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();

  const txOut = await db.runTransaction(async (tx) => {
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    if (!gsSnap.exists) return null;
    const gs = gsSnap.data() as GameStatePublic;
    if (!TAG_ALLOWED_PHASES.has(gs.phase)) return null;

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
      yellowZoneState: null,
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      eliminatedAtMs: nowMs,
      eliminatedByName: 'Eliminated — Yellow Zone Timeout',
      eliminationMethod: 'YELLOW_ZONE_TIMEOUT',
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
        : 'Previous target eliminated (Zone Violation) — new contract assigned.';
      writePrivatePlayerInTx(tx, priv, updatedPrev.uid);
    }

    return {
      displayName: target.displayName,
      attributionMode: gs.attributionMode,
      gameEnded: bridge.gameEnded,
    };
  });

  if (!txOut) return { ok: false };

  const publicMsg =
    txOut.attributionMode === 'FULL'
      ? `${txOut.displayName} eliminated — Yellow Zone Timeout (${input.zoneName})`
      : 'A player was eliminated after remaining inside a Yellow Warning Zone';

  await addPublicEvent(
    {
      type: 'DISQUALIFICATION',
      message: publicMsg,
      attributionState: txOut.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'YELLOW_ZONE_TIMEOUT_ELIMINATION',
    actorRole: input.actorRole ?? 'SYSTEM',
    actorId: input.actorId ?? 'YELLOW_ZONE_ENGINE',
    actorLabel: input.actorLabel ?? 'Yellow Zone Engine',
    subjectPlayerId: input.playerId,
    metadata: {
      zoneId: input.zoneId,
      zoneName: input.zoneName,
      accuracyMeters: input.accuracyMeters,
      triggerSource: input.triggerSource,
      gameEnded: txOut.gameEnded,
    },
  }).catch(() => undefined);

  return { ok: true, displayName: txOut.displayName, gameEnded: txOut.gameEnded };
}

/**
 * Zero-cron anti-Airplane-Mode sweep: finds active Yellow Zone players past
 * `expiresAtMs + yellowGraceSeconds * 1000` and eliminates them sequentially.
 * Respects `PAUSED`/`HEAD_START`/`LOBBY`/`ENDED` guards and dual-finalist safety!
 */
export async function sweepExpiredYellowZones(input?: {
  settings?: Partial<GpsSettingsDoc>;
  triggerSource?: 'SWEEP' | 'WAVE_REVEAL';
  actorId?: string;
  actorLabel?: string;
  nowMs?: number;
}): Promise<{ eliminatedCount: number; eliminatedNames: string[] }> {
  const db = getAdminDb();
  const nowMs = input?.nowMs ?? Date.now();
  const gs = await getOrInitGameState();
  if (!TAG_ALLOWED_PHASES.has(gs.phase)) {
    return { eliminatedCount: 0, eliminatedNames: [] };
  }

  const graceSec =
    input?.settings?.yellowGraceSeconds ?? DEFAULT_GPS_SETTINGS.yellowGraceSeconds;
  const cutoffMs = nowMs - Math.max(0, graceSec) * 1000;

  const expiredSnap = await db
    .collection('players_admin')
    .where('yellowZoneState.active', '==', true)
    .where('yellowZoneState.expiresAtMs', '<=', cutoffMs)
    .get();

  if (expiredSnap.empty) {
    return { eliminatedCount: 0, eliminatedNames: [] };
  }

  const expiredAlive = expiredSnap.docs
    .map((d) => d.data() as PlayerAdminDoc)
    .filter((p) => p.status === 'ALIVE' && p.yellowZoneState?.active && !p.yellowZoneState.frozenRemainingMs);

  if (expiredAlive.length === 0) {
    return { eliminatedCount: 0, eliminatedNames: [] };
  }

  // Dual-finalist guard: never leave 0 winners silently!
  if (gs.phase === 'FINALE_1V1' && expiredAlive.length >= 2) {
    await handleDualFinalistZoneViolation({
      finalists: expiredAlive.slice(0, 2).map((p) => ({
        playerId: p.playerId,
        displayName: p.displayName,
        zoneName: p.yellowZoneState?.sourceZoneName || 'Yellow Zone',
      })),
      mode: input?.settings?.dualFinalistViolationMode ?? 'ADMIN_REVIEW',
      actorId: input?.actorId ?? 'YELLOW_ZONE_ENGINE',
      actorLabel: input?.actorLabel ?? 'Yellow Zone Engine',
      nowMs,
    });
    return { eliminatedCount: 0, eliminatedNames: [] };
  }

  const eliminatedNames: string[] = [];
  for (const p of expiredAlive) {
    const res = await eliminateForYellowTimeout({
      playerId: p.playerId,
      zoneId: p.yellowZoneState?.sourceZoneId || 'YELLOW_ZONE',
      zoneName: p.yellowZoneState?.sourceZoneName || 'Yellow Warning Zone',
      accuracyMeters: p.yellowZoneState?.accuracyMeters ?? null,
      triggerSource: input?.triggerSource ?? 'SWEEP',
      actorId: input?.actorId,
      actorLabel: input?.actorLabel,
      nowMs,
    });
    if (res.ok && res.displayName) {
      eliminatedNames.push(res.displayName);
    }
    if (res.gameEnded) break;
  }

  return { eliminatedCount: eliminatedNames.length, eliminatedNames };
}

/**
 * Freezes every active Yellow Zone timer on game PAUSE so nobody gets
 * unfairly eliminated while coordinators hold the round.
 */
export async function freezeYellowTimersOnPause(nowMs: number): Promise<number> {
  const db = getAdminDb();
  const snap = await db
    .collection('players_admin')
    .where('yellowZoneState.active', '==', true)
    .get();
  if (snap.empty) return 0;

  const batch = db.batch();
  let count = 0;
  for (const d of snap.docs) {
    const p = d.data() as PlayerAdminDoc;
    if (!p.yellowZoneState?.active) continue;
    const frozenRemainingMs = Math.max(1000, p.yellowZoneState.expiresAtMs - nowMs);
    const nextState = { ...p.yellowZoneState, frozenRemainingMs };
    batch.update(d.ref, { yellowZoneState: nextState, updatedAtMs: nowMs });
    if (p.uid) {
      batch.set(
        db.collection('players_private').doc(p.uid),
        { yellowZoneState: nextState, updatedAtMs: nowMs },
        { merge: true }
      );
    }
    count++;
  }
  if (count > 0) await batch.commit();
  return count;
}

/**
 * Restores frozen Yellow Zone countdowns cleanly when resuming from PAUSE.
 */
export async function resumeYellowTimersFromPause(nowMs: number): Promise<number> {
  const db = getAdminDb();
  const snap = await db
    .collection('players_admin')
    .where('yellowZoneState.active', '==', true)
    .get();
  if (snap.empty) return 0;

  const batch = db.batch();
  let count = 0;
  for (const d of snap.docs) {
    const p = d.data() as PlayerAdminDoc;
    if (!p.yellowZoneState?.active || !p.yellowZoneState.frozenRemainingMs) continue;
    const rem = Math.max(1000, p.yellowZoneState.frozenRemainingMs);
    const nextState = {
      ...p.yellowZoneState,
      expiresAtMs: nowMs + rem,
      frozenRemainingMs: null,
    };
    batch.update(d.ref, { yellowZoneState: nextState, updatedAtMs: nowMs });
    if (p.uid) {
      batch.set(
        db.collection('players_private').doc(p.uid),
        { yellowZoneState: nextState, updatedAtMs: nowMs },
        { merge: true }
      );
    }
    count++;
  }
  if (count > 0) await batch.commit();
  return count;
}
