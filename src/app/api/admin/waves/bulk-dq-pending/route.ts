import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminBulkDqPendingSchema } from '@/lib/validation';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type { GameStatePublic, PlayerAdminDoc } from '@/types/game';

/**
 * Bulk-disqualifies selected `autoDqPending` players sequentially inside safe transactions.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminBulkDqPendingSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid player list.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();
  let removed = 0;

  for (const playerId of parsed.data.playerIds) {
    const done = await db.runTransaction(async (tx) => {
      const gsRef = gameStateRef();
      const gsSnap = await tx.get(gsRef);
      const gs = gsSnap.data() as GameStatePublic;
      const targetRef = db.collection('players_admin').doc(playerId);
      const tSnap = await tx.get(targetRef);
      if (!tSnap.exists) return false;
      const target = tSnap.data() as PlayerAdminDoc;
      if (target.status !== 'ALIVE') return false;

      const allSnap = await tx.get(db.collection('players_admin'));
      const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
      const aliveCount = allPlayers.filter((p) => p.status === 'ALIVE').length;
      const bridge = planPlayerRemovalBridge(target, aliveCount, gs.phase);

      let prevDoc: PlayerAdminDoc | null = null;
      let nextDoc: PlayerAdminDoc | null = null;
      if (bridge.prevId) {
        const pS = await tx.get(db.collection('players_admin').doc(bridge.prevId));
        if (pS.exists) prevDoc = pS.data() as PlayerAdminDoc;
      }
      if (bridge.nextId && bridge.nextId !== bridge.prevId) {
        const nS = await tx.get(db.collection('players_admin').doc(bridge.nextId));
        if (nS.exists) nextDoc = nS.data() as PlayerAdminDoc;
      }

      const updatedTarget: PlayerAdminDoc = {
        ...target,
        status: 'DISQUALIFIED',
        targetId: null,
        hunterId: null,
        autoDqPending: false,
        isPingExposed: false,
        eliminatedAtMs: nowMs,
        eliminatedByName: 'Removed — Missed Consecutive Waves',
        eliminationMethod: 'ADMIN_DQ',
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
        updatedNext = { ...nextDoc, hunterId: bridge.nextNewHunterId, updatedAtMs: nowMs };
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
        const nextTarget =
          updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId ? updatedNext : null;
        writePrivatePlayerInTx(
          tx,
          composePlayerPrivateDoc({
            player: updatedPrev,
            target: nextTarget,
            hunterNameForReveal: null,
            sectorMap,
            gameState: merged,
            nowMs,
          }),
          updatedPrev.uid
        );
      }
      return true;
    });

    if (done) removed++;
  }

  if (removed > 0) {
    await addPublicEvent({
      type: 'DISQUALIFICATION',
      message: `${removed} inactive operative(s) removed after missing consecutive Blackout Waves. Loop bridged.`,
      attributionState: 'ANONYMIZED',
    });
    await writeAuditLog({
      action: 'TWO_WAVE_BULK_DQ',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { removed, requestedCount: parsed.data.playerIds.length, reason: parsed.data.reason },
    });
  }

  return NextResponse.json({
    ok: true,
    removedCount: removed,
    message: `Disqualified ${removed} inactive player(s) and bridged loop cleanly (0 tag points).`,
  });
}
