import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminDqSchema } from '@/lib/validation';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type { GameStatePublic, PlayerAdminDoc, PublicEventDoc } from '@/types/game';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id: playerId } = await context.params;
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = adminDqSchema.safeParse(body);
  const reason = parsed.success ? parsed.data.reason : 'Rule violation';

  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  try {
    const txRes = await db.runTransaction(async (tx) => {
      const gsRef = gameStateRef();
      const gsSnap = await tx.get(gsRef);
      const gameState = gsSnap.data() as GameStatePublic;

      const targetRef = db.collection('players_admin').doc(playerId);
      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists) {
        return { ok: false as const, status: 404, error: 'Player not found.' };
      }
      const target = targetSnap.data() as PlayerAdminDoc;

      const allSnap = await tx.get(db.collection('players_admin'));
      const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
      const currentAlive = allPlayers.filter((p) => p.status === 'ALIVE').length;

      if (target.status !== 'ALIVE') {
        // Non-alive player: mark DQ without touching loop
        const updatedTarget: PlayerAdminDoc = {
          ...target,
          status: 'DISQUALIFIED',
          eliminatedAtMs: nowMs,
          eliminationMethod: 'ADMIN_DQ',
          updatedAtMs: nowMs,
        };
        tx.set(targetRef, updatedTarget);
        if (updatedTarget.uid) {
          writePrivatePlayerInTx(
            tx,
            composePlayerPrivateDoc({
              player: updatedTarget,
              target: null,
              hunterNameForReveal: null,
              sectorMap,
              gameState,
              nowMs,
            }),
            updatedTarget.uid
          );
        }
        return {
          ok: true as const,
          displayName: target.displayName,
          bridged: false,
          gameEnded: false,
        };
      }

      const bridge = planPlayerRemovalBridge(target, currentAlive, gameState.phase);

      let prevDoc: PlayerAdminDoc | null = null;
      let nextDoc: PlayerAdminDoc | null = null;

      if (bridge.prevId) {
        const pSnap = await tx.get(db.collection('players_admin').doc(bridge.prevId));
        if (pSnap.exists) prevDoc = pSnap.data() as PlayerAdminDoc;
      }
      if (bridge.nextId && bridge.nextId !== bridge.prevId) {
        const nSnap = await tx.get(db.collection('players_admin').doc(bridge.nextId));
        if (nSnap.exists) nextDoc = nSnap.data() as PlayerAdminDoc;
      }

      const updatedTarget: PlayerAdminDoc = {
        ...target,
        status: 'DISQUALIFIED',
        targetId: null,
        hunterId: null,
        isPingExposed: false,
        eliminatedAtMs: nowMs,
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
      const leaderboard = buildLeaderboard(nextAll, gameState.showLeaderboardNames, 10);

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

      const evRef = db.collection('public_events').doc();
      tx.set(evRef, {
        id: evRef.id,
        type: 'DISQUALIFICATION',
        message: `${target.displayName} was removed from play by coordinators. Target loop bridged.`,
        attributionState: gameState.attributionMode,
        timestampMs: nowMs,
      } satisfies PublicEventDoc);

      const mergedGs = { ...gameState, ...gsPatch } as GameStatePublic;
      if (updatedTarget.uid) {
        writePrivatePlayerInTx(
          tx,
          composePlayerPrivateDoc({
            player: updatedTarget,
            target: null,
            hunterNameForReveal: null,
            sectorMap,
            gameState: mergedGs,
            nowMs,
          }),
          updatedTarget.uid
        );
      }
      if (updatedPrev?.uid) {
        const prevTargetDoc =
          updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId
            ? updatedNext
            : null;
        writePrivatePlayerInTx(
          tx,
          composePlayerPrivateDoc({
            player: updatedPrev,
            target: prevTargetDoc,
            hunterNameForReveal: null,
            sectorMap,
            gameState: mergedGs,
            nowMs,
          }),
          updatedPrev.uid
        );
      }

      return {
        ok: true as const,
        displayName: target.displayName,
        bridged: true,
        gameEnded: bridge.gameEnded,
      };
    });

    if (!txRes.ok) {
      return NextResponse.json({ error: txRes.error }, { status: txRes.status });
    }

    await writeAuditLog({
      action: 'PLAYER_DISQUALIFIED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      subjectPlayerId: playerId,
      metadata: {
        playerName: txRes.displayName,
        reason,
        bridged: txRes.bridged,
        gameEnded: txRes.gameEnded,
      },
    });

    return NextResponse.json({
      ok: true,
      message: txRes.bridged
        ? `${txRes.displayName} disqualified and loop bridged cleanly (0 tag points awarded).`
        : `${txRes.displayName} marked disqualified.`,
    });
  } catch (err) {
    console.error('[api/admin/players/dq]', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to disqualify player.' },
      { status: 500 }
    );
  }
}
