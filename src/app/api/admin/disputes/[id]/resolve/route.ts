import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminDisputeResolveSchema } from '@/lib/validation';
import type { AnomalyAlertDoc } from '@/types/game';
import {
  buildLeaderboard,
  computeWinners,
  planDisputeRevert,
} from '@/lib/game-engine';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type { DisputeDoc, GameStatePublic, PlayerAdminDoc, PublicEventDoc } from '@/types/game';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id: disputeId } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = adminDisputeResolveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid dispute resolution.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  try {
    const txRes = await db.runTransaction(async (tx) => {
      const disputeRef = db.collection('disputes').doc(disputeId);
      const disputeSnap = await tx.get(disputeRef);
      if (!disputeSnap.exists) {
        return { ok: false as const, status: 404, error: 'Dispute not found.' };
      }
      const dispute = disputeSnap.data() as DisputeDoc;
      if (dispute.status !== 'OPEN') {
        return { ok: false as const, status: 409, error: 'Dispute is already resolved.' };
      }

      const reporterRef = db.collection('players_admin').doc(dispute.reporterPlayerId);
      const reporterSnap = await tx.get(reporterRef);
      const reporter = reporterSnap.data() as PlayerAdminDoc | undefined;

      if (parsed.data.decision === 'DISMISSED') {
        tx.update(disputeRef, {
          status: 'DISMISSED',
          resolvedBy: auth.user.email || auth.user.uid,
          resolutionNote: parsed.data.resolutionNote || 'Tag upheld as valid.',
          resolvedAtMs: nowMs,
        });
        if (reporter) {
          const nextDismissed = (reporter.dismissedDisputeCount ?? 0) + 1;
          tx.update(reporterRef, { dismissedDisputeCount: nextDismissed, updatedAtMs: nowMs });
          if (nextDismissed >= 2) {
            const alertRef = db.collection('anomaly_alerts').doc();
            tx.set(alertRef, {
              id: alertRef.id,
              type: 'REPEATED_DISPUTE_SPAM',
              severity: 'MEDIUM',
              status: 'OPEN',
              summary: `${reporter.displayName} has filed ${nextDismissed} dismissed disputes.`,
              playerIds: [reporter.playerId],
              playerNames: [reporter.displayName],
              metadata: { dismissedDisputeCount: nextDismissed },
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
            } satisfies AnomalyAlertDoc);
          }
        }
        if (reporter?.uid) {
          tx.set(
            db.collection('players_private').doc(reporter.uid),
            { activeDisputeId: null, updatedAtMs: nowMs },
            { merge: true }
          );
        }
        return {
          ok: true as const,
          decision: 'DISMISSED' as const,
          message: 'Dispute dismissed. Original elimination stands.',
        };
      }

      // UPHELD_REVERT
      const gsRef = gameStateRef();
      const gsSnap = await tx.get(gsRef);
      const gameState = gsSnap.data() as GameStatePublic;
      const hunterRef = db.collection('players_admin').doc(dispute.hunterPlayerId);
      const hunterSnap = await tx.get(hunterRef);

      if (!reporter || !hunterSnap.exists) {
        return {
          ok: false as const,
          status: 404,
          error: 'Original hunter or target player document missing.',
        };
      }
      const hunter = hunterSnap.data() as PlayerAdminDoc;

      const allSnap = await tx.get(db.collection('players_admin'));
      const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
      const currentAlive = allPlayers.filter((p) => p.status === 'ALIVE').length;

      let inheritedDoc: PlayerAdminDoc | null = null;
      if (dispute.inheritedTargetId) {
        const inhSnap = await tx.get(
          db.collection('players_admin').doc(dispute.inheritedTargetId)
        );
        if (inhSnap.exists) inheritedDoc = inhSnap.data() as PlayerAdminDoc;
      }

      const plan = planDisputeRevert({
        hunter,
        eliminatedTarget: reporter,
        inheritedTargetId: dispute.inheritedTargetId,
        inheritedTargetStatus: inheritedDoc?.status ?? null,
        aliveCount: currentAlive,
        currentPhase: gameState.phase,
        forceOverride: parsed.data.forceOverride,
      });

      if (!plan.ok) {
        return {
          ok: false as const,
          status: 409,
          conflict: Boolean(plan.conflict),
          error: plan.message,
        };
      }

      const nextNodeRef = db.collection('players_admin').doc(plan.restoredTargetTargetId!);
      const nextNodeSnap = await tx.get(nextNodeRef);
      const nextNode = nextNodeSnap.data() as PlayerAdminDoc;

      const updatedHunter: PlayerAdminDoc = {
        ...hunter,
        targetId: plan.hunterNewTargetId!,
        hunterId:
          plan.newAliveCount === 2 ? reporter.playerId : hunter.hunterId,
        tagsCount: plan.hunterNewTagsCount!,
        updatedAtMs: nowMs,
      };
      const updatedReporter: PlayerAdminDoc = {
        ...reporter,
        status: 'ALIVE',
        hunterId: plan.restoredTargetHunterId!,
        targetId: plan.restoredTargetTargetId!,
        eliminatedAtMs: null,
        eliminatedById: null,
        eliminatedByName: null,
        eliminationMethod: null,
        eliminationSectorId: null,
        eliminationWaveNumber: null,
        eliminationEventId: null,
        updatedAtMs: nowMs,
      };
      const updatedNextNode: PlayerAdminDoc = {
        ...nextNode,
        hunterId: reporter.playerId,
        ...(plan.newAliveCount === 2 ? { targetId: reporter.playerId } : {}),
        updatedAtMs: nowMs,
      };

      tx.set(hunterRef, updatedHunter);
      tx.set(reporterRef, updatedReporter);
      if (updatedNextNode.playerId !== updatedHunter.playerId) {
        tx.set(nextNodeRef, updatedNextNode);
      }

      tx.update(disputeRef, {
        status: 'UPHELD_REVERT',
        resolvedBy: auth.user.email || auth.user.uid,
        resolutionNote: parsed.data.resolutionNote || plan.message,
        resolvedAtMs: nowMs,
      });

      const nextAll = allPlayers.map((p) => {
        if (p.playerId === updatedHunter.playerId) return updatedHunter;
        if (p.playerId === updatedReporter.playerId) return updatedReporter;
        if (p.playerId === updatedNextNode.playerId) return updatedNextNode;
        return p;
      });
      const winners = computeWinners(nextAll);
      const leaderboard = buildLeaderboard(nextAll, gameState.showLeaderboardNames, 10);

      const gsPatch: Partial<GameStatePublic> = {
        aliveCount: plan.newAliveCount!,
        totalEliminations: Math.max(0, gameState.totalEliminations - 1),
        phase: plan.newPhase!,
        leaderboard,
        topHunterPlayerIds: winners.topHunterPlayerIds,
        topHunterDisplayNames: winners.topHunterDisplayNames,
        topHunterTags: winners.topHunterTags,
        ...(plan.newPhase !== 'ENDED'
          ? { winnerPlayerId: null, winnerDisplayName: null, gameEndedAtMs: null }
          : {}),
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      };
      tx.set(gsRef, gsPatch, { merge: true });

      const evRef = db.collection('public_events').doc();
      tx.set(evRef, {
        id: evRef.id,
        type: 'DISPUTE_REVERT',
        message: `DISPUTE UPHELD — ${reporter.displayName} reinstated into the loop.`,
        attributionState: gameState.attributionMode,
        timestampMs: nowMs,
      } satisfies PublicEventDoc);

      const mergedGs = { ...gameState, ...gsPatch } as GameStatePublic;
      if (updatedHunter.uid) {
        writePrivatePlayerInTx(
          tx,
          composePlayerPrivateDoc({
            player: updatedHunter,
            target: updatedReporter,
            hunterNameForReveal: null,
            sectorMap,
            gameState: mergedGs,
            nowMs,
          }),
          updatedHunter.uid
        );
      }
      if (updatedReporter.uid) {
        writePrivatePlayerInTx(
          tx,
          composePlayerPrivateDoc({
            player: updatedReporter,
            target:
              updatedReporter.targetId === updatedHunter.playerId
                ? updatedHunter
                : updatedNextNode,
            hunterNameForReveal: null,
            sectorMap,
            gameState: mergedGs,
            activeDisputeId: null,
            nowMs,
          }),
          updatedReporter.uid
        );
      }

      return {
        ok: true as const,
        decision: 'UPHELD_REVERT' as const,
        message: plan.message,
      };
    });

    if (!txRes.ok) {
      return NextResponse.json(
        { error: txRes.error, conflict: 'conflict' in txRes ? txRes.conflict : false },
        { status: txRes.status }
      );
    }

    await writeAuditLog({
      action: `DISPUTE_${txRes.decision}`,
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        disputeId,
        note: parsed.data.resolutionNote,
        forceOverride: parsed.data.forceOverride,
      },
    });

    return NextResponse.json(txRes);
  } catch (err) {
    console.error('[api/admin/disputes/resolve]', err);
    return NextResponse.json(
      { error: 'Failed to resolve dispute.' },
      { status: 500 }
    );
  }
}
