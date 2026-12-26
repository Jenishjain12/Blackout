// ==============================================================================
// BLACKOUT // ATOMIC TAG TRANSACTION SERVICE
// Shared by /api/play/tag, /api/marshal/manual-tag, and /api/admin/demo/simulate-step.
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import {
  buildLeaderboard,
  computeWinners,
  formatPublicEliminationMessage,
  isRevokedTokenMatch,
  planTagExecution,
} from '@/lib/game-engine';
import { detectAndPersistTagAnomalies } from '@/lib/anomaly-detector';
import { qualifiesForApexStrike } from '@/lib/awards';
import type { AnomalyAlertDoc } from '@/types/game';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getSectorMap,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type {
  AuditLogDoc,
  EliminationMethod,
  GameStatePublic,
  PlayerAdminDoc,
  PublicEventDoc,
} from '@/types/game';

export interface ExecuteAtomicTagParams {
  hunterPlayerId: string;
  method: 'QR' | 'CODE' | 'MARSHAL_MANUAL';
  tokenOrCode: string;
  sectorId?: string | null;
  actorRole: 'PLAYER' | 'MARSHAL' | 'ADMIN' | 'SYSTEM';
  actorId: string;
  actorLabel: string;
  note?: string;
  idempotencyKey?: string;
  ipHash?: string | null;
}

export type ExecuteAtomicTagResponse =
  | {
      ok: true;
      eliminatedTargetName: string;
      newTargetName: string | null;
      hunterTagsCount: number;
      newAliveCount: number;
      gameEnded: boolean;
      enteredFinale1v1: boolean;
      publicEventId: string;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
      retryAfterSeconds?: number;
    };

export async function executeAtomicTag(
  params: ExecuteAtomicTagParams
): Promise<ExecuteAtomicTagResponse> {
  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  // Optional idempotency guard for flaky outdoor 4G double-taps
  if (params.idempotencyKey) {
    const idemRef = db.collection('rate_limits').doc(`idem_${params.idempotencyKey}`);
    const existingIdem = await idemRef.get();
    if (existingIdem.exists) {
      const cached = existingIdem.data() as ExecuteAtomicTagResponse;
      if (cached.ok) return cached;
    }
  }

  const { response: txResult, anomalyPayload: committedAnomalyPayload } = await db.runTransaction(
    async (
      tx
    ): Promise<{
      response: ExecuteAtomicTagResponse;
      anomalyPayload: {
        hunterId: string;
        hunterName: string;
        targetId: string;
        targetName: string;
        sectorId: string | null;
        hunterLastIpHash?: string | null;
        targetLastIpHash?: string | null;
        gameStartedAtMs?: number | null;
      } | null;
    }> => {
      const fail = (response: ExecuteAtomicTagResponse) => ({ response, anomalyPayload: null });
      const gsRef = gameStateRef();
      const gsSnap = await tx.get(gsRef);
      if (!gsSnap.exists) {
        return fail({
          ok: false,
          httpStatus: 409,
          code: 'GAME_NOT_INITIALIZED',
          message: 'Game session has not been initialized yet.',
        });
      }
      const gameState = gsSnap.data() as GameStatePublic;

      const hunterRef = db.collection('players_admin').doc(params.hunterPlayerId);
      const hunterSnap = await tx.get(hunterRef);
      if (!hunterSnap.exists) {
        return fail({
          ok: false,
          httpStatus: 404,
          code: 'HUNTER_NOT_FOUND',
          message: 'Hunter profile not found.',
        });
      }
      const hunter = hunterSnap.data() as PlayerAdminDoc;

      if (!hunter.targetId) {
        return fail({
          ok: false,
          httpStatus: 409,
          code: 'NO_ACTIVE_TARGET',
          message:
            gameState.phase === 'ENDED'
              ? 'Target already eliminated — Round concluded.'
              : 'No active target assigned right now.',
        });
      }

      const targetRef = db.collection('players_admin').doc(hunter.targetId);
      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists) {
        return fail({
          ok: false,
          httpStatus: 409,
          code: 'TARGET_NOT_FOUND',
          message: 'Assigned target record missing. Alert a coordinator.',
        });
      }
      const target = targetSnap.data() as PlayerAdminDoc;

    // Fetch inherited target inside same transaction so we can rewire cleanly
    let inheritedTarget: PlayerAdminDoc | null = null;
    const inheritedRef =
      target.targetId && target.targetId !== hunter.playerId
        ? db.collection('players_admin').doc(target.targetId)
        : null;
    if (inheritedRef) {
      const inhSnap = await tx.get(inheritedRef);
      if (inhSnap.exists) {
        inheritedTarget = inhSnap.data() as PlayerAdminDoc;
      }
    }

    // Use authoritative `gameState.aliveCount` instead of scanning all 100+ players_admin docs.
    // Query only top-10 by tagsCount (auto-indexed single field) for leaderboard & Top Hunter,
    // and check survivors only when near Finale 1v1 / end condition.
    const currentAliveCount = Math.max(0, gameState.aliveCount ?? 0);
    const topByTagsSnap = await tx.get(
      db.collection('players_admin').orderBy('tagsCount', 'desc').limit(10)
    );
    const topPlayersById = new Map<string, PlayerAdminDoc>();
    for (const d of topByTagsSnap.docs) {
      topPlayersById.set(d.id, d.data() as PlayerAdminDoc);
    }
    topPlayersById.set(hunter.playerId, hunter);
    topPlayersById.set(target.playerId, target);
    if (inheritedTarget) {
      topPlayersById.set(inheritedTarget.playerId, inheritedTarget);
    }

    let resolvedAliveCount = currentAliveCount;
    if (currentAliveCount <= 3) {
      const survivorsSnap = await tx.get(
        db.collection('players_admin').where('status', '==', 'ALIVE').limit(4)
      );
      resolvedAliveCount = survivorsSnap.size;
      for (const d of survivorsSnap.docs) {
        topPlayersById.set(d.id, d.data() as PlayerAdminDoc);
      }
    }

    const plan = planTagExecution({
      phase: gameState.phase,
      aliveCount: resolvedAliveCount,
      hunter,
      target,
      method: params.method,
      tokenOrCode: params.tokenOrCode,
      nowMs,
    });

    let anomalyPayload: {
      hunterId: string;
      hunterName: string;
      targetId: string;
      targetName: string;
      sectorId: string | null;
      hunterLastIpHash?: string | null;
      targetLastIpHash?: string | null;
      gameStartedAtMs?: number | null;
    } | null = null;

    if (!plan.ok) {
      // Check if attacker scanned a REVOKED decoy/replaced badge on the assigned target
      // (avoids scanning all 100+ players_admin docs inside the transaction)
      const matchedRevoked = isRevokedTokenMatch(
        params.tokenOrCode,
        target.revokedTokenHashes
      );
      if (matchedRevoked) {
        const auditRef = db.collection('audit_log').doc();
        tx.set(auditRef, {
          logId: auditRef.id,
          action: 'REVOKED_BADGE_SCAN_ATTEMPT',
          actorRole: params.actorRole,
          actorId: params.actorId,
          actorLabel: params.actorLabel,
          subjectPlayerId: hunter.playerId,
          targetPlayerId: target.playerId,
          metadata: { method: params.method },
          timestampMs: nowMs,
        } satisfies AuditLogDoc);
        const alertRef = db.collection('anomaly_alerts').doc();
        tx.set(alertRef, {
          id: alertRef.id,
          type: 'REVOKED_BADGE_SCAN_ATTEMPT',
          severity: 'CRITICAL',
          status: 'OPEN',
          summary: `${hunter.displayName} scanned a revoked/replaced badge token.`,
          playerIds: [hunter.playerId, target.playerId],
          playerNames: [hunter.displayName, target.displayName],
          metadata: { method: params.method },
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        } satisfies AnomalyAlertDoc);
      }

      // Persist rate-limit / lockout counters atomically when a backup code fails
      if (plan.failedAttemptUpdate) {
        const nextLockoutCount = plan.failedAttemptUpdate.lockedNow
          ? (hunter.codeLockoutCount ?? 0) + 1
          : hunter.codeLockoutCount ?? 0;

        tx.update(hunterRef, {
          failedCodeAttempts: plan.failedAttemptUpdate.failedCodeAttempts,
          failedCodeWindowStartMs: plan.failedAttemptUpdate.failedCodeWindowStartMs,
          codeLockoutUntilMs: plan.failedAttemptUpdate.codeLockoutUntilMs,
          codeLockoutCount: nextLockoutCount,
          updatedAtMs: nowMs,
        });
        if (hunter.uid) {
          const privRef = db.collection('players_private').doc(hunter.uid);
          tx.set(
            privRef,
            {
              codeLockoutUntilMs: plan.failedAttemptUpdate.codeLockoutUntilMs,
              updatedAtMs: nowMs,
            },
            { merge: true }
          );
        }
        if (plan.failedAttemptUpdate.lockedNow && nextLockoutCount >= 2) {
          const alertRef = db.collection('anomaly_alerts').doc();
          tx.set(alertRef, {
            id: alertRef.id,
            type: 'REPEATED_CODE_LOCKOUTS',
            severity: 'HIGH',
            status: 'OPEN',
            summary: `${hunter.displayName} triggered backup-code lockout ${nextLockoutCount} times (brute-force risk).`,
            playerIds: [hunter.playerId],
            playerNames: [hunter.displayName],
            metadata: { lockoutCount: nextLockoutCount },
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
          } satisfies AnomalyAlertDoc);
        }
        const auditRef = db.collection('audit_log').doc();
        const auditDoc: AuditLogDoc = {
          logId: auditRef.id,
          action: plan.failedAttemptUpdate.lockedNow
            ? 'BACKUP_CODE_LOCKOUT'
            : 'BACKUP_CODE_FAILED',
          actorRole: params.actorRole,
          actorId: params.actorId,
          actorLabel: params.actorLabel,
          subjectPlayerId: hunter.playerId,
          targetPlayerId: target.playerId,
          metadata: {
            attempts: plan.failedAttemptUpdate.failedCodeAttempts,
            lockedNow: plan.failedAttemptUpdate.lockedNow,
            lockoutCount: nextLockoutCount,
          },
          timestampMs: nowMs,
        };
        tx.set(auditRef, auditDoc);
      }

      return fail({
        ok: false,
        httpStatus: plan.httpStatus,
        code: plan.code,
        message: plan.message,
        retryAfterSeconds: plan.retryAfterSeconds,
      });
    }

    anomalyPayload = {
      hunterId: hunter.playerId,
      hunterName: hunter.displayName,
      targetId: target.playerId,
      targetName: target.displayName,
      sectorId: params.sectorId ?? target.lastSectorId ?? null,
      hunterLastIpHash: params.ipHash ?? hunter.lastIpHash ?? null,
      targetLastIpHash: target.lastIpHash ?? null,
      gameStartedAtMs: gameState.gameStartedAtMs ?? null,
    };

    const effectiveSectorId =
      params.sectorId && sectorMap.has(params.sectorId)
        ? params.sectorId
        : target.lastSectorId && sectorMap.has(target.lastSectorId)
          ? target.lastSectorId
          : null;
    const effectiveSectorName = effectiveSectorId
      ? sectorMap.get(effectiveSectorId)?.name ?? null
      : null;

    const eliminationMethod: EliminationMethod = params.method;
    const publicEventRef = db.collection('public_events').doc();
    const waveNumber =
      gameState.activeWave?.status === 'ACTIVE'
        ? gameState.activeWave.waveNumber
        : target.lastCheckInWaveNumber || null;

    const apexCheck = qualifiesForApexStrike({
      method: eliminationMethod,
      waveStartedAtMs:
        gameState.activeWave?.status === 'ACTIVE' ? gameState.activeWave.startedAtMs : null,
      waveEndsAtMs:
        gameState.activeWave?.status === 'ACTIVE' ? gameState.activeWave.endsAtMs : null,
      tagAtMs: nowMs,
    });
    const betterApex =
      apexCheck.qualifies &&
      apexCheck.elapsedSeconds !== null &&
      (hunter.fastestWaveTagSeconds === null ||
        hunter.fastestWaveTagSeconds === undefined ||
        apexCheck.elapsedSeconds < hunter.fastestWaveTagSeconds);

    // 1. Update Hunter
    const updatedHunter: PlayerAdminDoc = {
      ...hunter,
      targetId: plan.hunterNewTargetId,
      hunterId: plan.gameEnded ? null : hunter.hunterId,
      tagsCount: plan.hunterNewTagsCount,
      lastTagAtMs: nowMs,
      lastSectorId: effectiveSectorId ?? hunter.lastSectorId,
      failedCodeAttempts: 0,
      failedCodeWindowStartMs: 0,
      codeLockoutUntilMs: null,
      ...(betterApex
        ? {
            fastestWaveTagSeconds: apexCheck.elapsedSeconds,
            fastestWaveTagNumber: gameState.activeWave?.waveNumber ?? null,
          }
        : {}),
      updatedAtMs: nowMs,
    };
    tx.set(hunterRef, updatedHunter);

    // 2. Update Eliminated Target
    const updatedTarget: PlayerAdminDoc = {
      ...target,
      status: 'ELIMINATED',
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      gpsOffExpiresAtMs: null,
      pendingLivenessReview: false,
      pendingLivenessReason: null,
      eliminatedAtMs: nowMs,
      eliminatedById: hunter.playerId,
      eliminatedByName: hunter.displayName,
      eliminationMethod,
      eliminationSectorId: effectiveSectorId,
      eliminationWaveNumber: waveNumber,
      eliminationEventId: publicEventRef.id,
      updatedAtMs: nowMs,
    };
    tx.set(targetRef, updatedTarget);
    tx.set(
      db.collection('player_locations').doc(target.playerId),
      {
        gpsOffStartedAtMs: null,
        gpsOffExpiresAtMs: null,
        offlineTimerFrozenRemainingMs: null,
        gpsOffTimerFrozenRemainingMs: null,
      },
      { merge: true }
    );

    // 3. Rewire Inherited Target's hunter pointer (unless game ended or 1v1 where inherited === hunter)
    let updatedInherited: PlayerAdminDoc | null = null;
    if (!plan.gameEnded && inheritedTarget && inheritedRef) {
      updatedInherited = {
        ...inheritedTarget,
        hunterId: hunter.playerId,
        updatedAtMs: nowMs,
      };
      tx.set(inheritedRef, updatedInherited);
    } else if (plan.enteredFinale1v1 && target.targetId === hunter.playerId) {
      // Unreachable when transitioning 3->2, kept defensive
      updatedHunter.hunterId = inheritedTarget?.playerId ?? null;
    }

    // Special 3 -> 2 transition check:
    // If remaining cycle is {hunter, inherited}, inherited.targetId is already hunter.playerId.
    const nextTargetDoc = plan.gameEnded
      ? null
      : plan.hunterNewTargetId === inheritedTarget?.playerId
        ? updatedInherited
        : null;

    // 4. Write sanitized public_events entry (never store raw hunterName while anonymized!)
    const publicMsg = formatPublicEliminationMessage({
      hunterName: hunter.displayName,
      targetName: target.displayName,
      sectorName: effectiveSectorName,
      attributionMode: gameState.attributionMode,
      gameEnded: plan.gameEnded,
      postGameRevealUnlocked: gameState.postGameRevealUnlocked,
    });

    const publicEvent: PublicEventDoc = {
      id: publicEventRef.id,
      type: 'ELIMINATION',
      message: publicMsg,
      sectorId: effectiveSectorId,
      sectorName: effectiveSectorName,
      waveNumber,
      attributionState: gameState.attributionMode,
      revealEligible: true,
      timestampMs: nowMs,
    };
    tx.set(publicEventRef, publicEvent);

    // Optional phase change public event
    if (plan.enteredFinale1v1) {
      const finaleEvRef = db.collection('public_events').doc();
      tx.set(finaleEvRef, {
        id: finaleEvRef.id,
        type: 'PHASE_CHANGE',
        message: 'FINAL 1v1 SHOWDOWN — Only two operatives remain inside the loop.',
        attributionState: gameState.attributionMode,
        timestampMs: nowMs + 1,
      } satisfies PublicEventDoc);
    } else if (plan.gameEnded) {
      const endEvRef = db.collection('public_events').doc();
      tx.set(endEvRef, {
        id: endEvRef.id,
        type: 'GAME_OVER',
        message: `ROUND CONCLUDED — Champion crowned: ${hunter.displayName}.`,
        attributionState: 'FULL',
        timestampMs: nowMs + 1,
      } satisfies PublicEventDoc);
    }

    // 5. Recompute counts, leaderboard & winners from the bounded top-10 candidate set
    topPlayersById.set(updatedHunter.playerId, updatedHunter);
    topPlayersById.set(updatedTarget.playerId, updatedTarget);
    if (updatedInherited) {
      topPlayersById.set(updatedInherited.playerId, updatedInherited);
    }
    const nextPlayersList = Array.from(topPlayersById.values());

    const winners = computeWinners(nextPlayersList);
    const championId = plan.gameEnded ? updatedHunter.playerId : winners.winnerPlayerId;
    const championName = plan.gameEnded ? updatedHunter.displayName : winners.winnerDisplayName;
    const leaderboard = buildLeaderboard(
      nextPlayersList,
      gameState.showLeaderboardNames,
      10
    );

    const updatedGameState: Partial<GameStatePublic> = {
      phase: plan.newPhase,
      aliveCount: Math.max(0, plan.newAliveCount),
      totalEliminations: gameState.totalEliminations + 1,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      lastEventSectorId: effectiveSectorId,
      lastEventAtMs: nowMs,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
      ...(plan.enteredFinale1v1 ? { phaseStartedAtMs: nowMs } : {}),
      ...(plan.gameEnded
        ? {
            gameEndedAtMs: nowMs,
            phaseStartedAtMs: nowMs,
            phaseEndsAtMs: null,
            winnerPlayerId: championId,
            winnerDisplayName: championName,
          }
        : {}),
    };
    tx.set(gsRef, updatedGameState, { merge: true });

    // Pulse sector timestamp for /display map ripple
    if (effectiveSectorId) {
      tx.set(
        db.collection('sectors').doc(effectiveSectorId),
        { lastEliminationAtMs: nowMs },
        { merge: true }
      );
    }

    // 6. Update players_private for hunter & target inside the exact same transaction
    const mergedGs = { ...gameState, ...updatedGameState } as GameStatePublic;
    if (updatedHunter.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedHunter,
          target: nextTargetDoc,
          hunterNameForReveal: null,
          sectorMap,
          gameState: mergedGs,
          nowMs,
        }),
        updatedHunter.uid
      );
    }
    if (updatedTarget.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedTarget,
          target: null,
          hunterNameForReveal: plan.gameEnded ? updatedHunter.displayName : null,
          sectorMap,
          gameState: mergedGs,
          nowMs,
        }),
        updatedTarget.uid
      );
    }

    // 7. Immutable audit log with full raw names & metadata
    const auditRef = db.collection('audit_log').doc();
    const auditDoc: AuditLogDoc = {
      logId: auditRef.id,
      action: 'ELIMINATION',
      actorRole: params.actorRole,
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      subjectPlayerId: hunter.playerId,
      targetPlayerId: target.playerId,
      publicEventId: publicEventRef.id,
      metadata: {
        hunterName: hunter.displayName,
        targetName: target.displayName,
        inheritedTargetId: target.targetId,
        method: eliminationMethod,
        sectorId: effectiveSectorId,
        sectorName: effectiveSectorName,
        waveNumber,
        gameEnded: plan.gameEnded,
        enteredFinale1v1: plan.enteredFinale1v1,
        note: params.note ?? null,
      },
      timestampMs: nowMs,
    };
    tx.set(auditRef, auditDoc);

    const response: ExecuteAtomicTagResponse = {
      ok: true,
      eliminatedTargetName: target.displayName,
      newTargetName: nextTargetDoc?.displayName ?? null,
      hunterTagsCount: plan.hunterNewTagsCount,
      newAliveCount: plan.newAliveCount,
      gameEnded: plan.gameEnded,
      enteredFinale1v1: plan.enteredFinale1v1,
      publicEventId: publicEventRef.id,
    };

    if (params.idempotencyKey) {
      tx.set(db.collection('rate_limits').doc(`idem_${params.idempotencyKey}`), {
        ...response,
        expiresAtMs: nowMs + 10 * 60 * 1000,
        createdAtMs: nowMs,
      });
    }

    return { response, anomalyPayload };
  });

  if (txResult.ok) {
    invalidateCache(CACHE_KEYS.GAME_STATE);
    if (committedAnomalyPayload) {
      await detectAndPersistTagAnomalies({ ...committedAnomalyPayload, nowMs });
    }
  }

  return txResult;
}
