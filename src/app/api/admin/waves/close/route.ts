import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
  planWaveCloseEscalation,
} from '@/lib/game-engine';
import { DEFAULT_AUTO_DQ_MISSED_WAVES } from '@/lib/constants';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import { getOrInitGpsSettings, triggerGlobalRevealAndSweep } from '@/lib/gps-service';
import { sweepExpiredLiveness } from '@/lib/liveness-watchdog';
import { getLocationStore } from '@/lib/location-store';
import { haversineMeters } from '@/lib/geo-math';
import { computeWaveGhostStep } from '@/lib/awards';
import type { GameStatePublic, PlayerAdminDoc, WaveDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const state = await getOrInitGameState();
  const sectorMap = await getSectorMap();

  if (!state.activeWave || state.activeWave.status !== 'ACTIVE') {
    return NextResponse.json(
      { error: 'No active Blackout Wave to close.' },
      { status: 409 }
    );
  }

  try {
    const waveRef = db.collection('waves').doc(state.activeWave.waveId);
    const waveSnap = await waveRef.get();
    if (!waveSnap.exists) {
      return NextResponse.json({ error: 'Active wave document not found.' }, { status: 404 });
    }
    const wave = waveSnap.data() as WaveDoc;

    const requiresCheckpointScan = wave.requiresCheckpointScan !== false;
    const gpsSettings = await getOrInitGpsSettings();
    const nextWaveScheduledAtMs =
      gpsSettings.waveIntervalMinutes && gpsSettings.waveIntervalMinutes > 0
        ? nowMs + gpsSettings.waveIntervalMinutes * 60 * 1000
        : null;

    // Pure Manhunt Radar-Only waves (`requiresCheckpointScan: false`) never penalize missed check-ins!
    if (!requiresCheckpointScan) {
      const [alivePlayersSnap, liveLocs] = await Promise.all([
        db.collection('players_admin').where('status', '==', 'ALIVE').get(),
        getLocationStore().getAllLiveLocations(),
      ]);
      const locMap = new Map(liveLocs.map((l) => [l.playerId, l]));
      const ghostMinDist = state.ghostMinDistanceMeters ?? 25;

      const batch = db.batch();
      for (const pd of alivePlayersSnap.docs) {
        const p = pd.data() as PlayerAdminDoc;
        const tLoc = locMap.get(p.playerId);
        const hLoc = p.hunterId ? locMap.get(p.hunterId) : undefined;
        let minDist: number | null = null;
        if (
          tLoc &&
          hLoc &&
          tLoc.accuracyMeters <= 30 &&
          hLoc.accuracyMeters <= 30 &&
          !p.gpsSpoofFlagged
        ) {
          minDist = Math.round(haversineMeters(hLoc, tLoc) * 10) / 10;
        }
        const ghostStep = computeWaveGhostStep({
          currentStreak: p.ghostWaveStreak ?? 0,
          maxStreak: p.maxGhostWaveStreak ?? 0,
          totalGhostWaves: p.ghostTotalWaves ?? 0,
          minHunterDistanceMeters: minDist,
          ghostMinDistanceMeters: ghostMinDist,
        });
        const closer =
          minDist !== null &&
          minDist >= 0.5 &&
          (!p.closestHunterApproach || minDist < p.closestHunterApproach.meters);

        batch.update(pd.ref, {
          wavesSurvivedCount: (p.wavesSurvivedCount ?? 0) + 1,
          ...ghostStep,
          ...(closer && p.hunterId
            ? {
                closestHunterApproach: {
                  meters: minDist!,
                  waveNumber: wave.waveNumber,
                  hunterId: p.hunterId,
                  sectorName: p.lastSectorId ? sectorMap.get(p.lastSectorId)?.name ?? null : null,
                  atMs: nowMs,
                },
              }
            : {}),
          updatedAtMs: nowMs,
        });
      }

      batch.update(waveRef, {
        status: 'CLOSED',
        closedAtMs: nowMs,
        exposedPlayerIds: [],
        exposedCount: 0,
      });
      batch.set(
        gameStateRef(),
        {
          activeWave: {
            ...state.activeWave,
            status: 'CLOSED',
            exposedCount: 0,
            checkedInCount: wave.checkedInPlayerIds.length,
          },
          nextWaveScheduledAtMs,
          serverTimeMs: nowMs,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await batch.commit();
      invalidateCache(CACHE_KEYS.GAME_STATE);

      await addPublicEvent(
        {
          type: 'WAVE_END',
          waveNumber: wave.waveNumber,
          message: `BLACKOUT WAVE ${wave.waveNumber} ENDED — Signals dark.`,
          attributionState: state.attributionMode,
        },
        nowMs
      );

      let revealSummary = null;
      if (gpsSettings.gpsEnabled && gpsSettings.autoRevealAfterWave) {
        revealSummary = await triggerGlobalRevealAndSweep({
          triggeredBy: 'WAVE_CLOSE',
          waveNumber: wave.waveNumber,
          actorId: auth.user.uid,
          actorLabel: auth.user.email || 'Admin',
          nowMs,
        });
      } else {
        await sweepExpiredLiveness({
          triggerSource: 'WAVE_CLOSE',
          settings: gpsSettings,
          actorId: auth.user.uid,
          actorLabel: auth.user.email || 'Admin',
          nowMs,
        }).catch(() => undefined);
      }

      await writeAuditLog({
        action: 'WAVE_CLOSED',
        actorRole: 'ADMIN',
        actorId: auth.user.uid,
        actorLabel: auth.user.email || 'Admin',
        metadata: {
          waveId: wave.waveId,
          waveNumber: wave.waveNumber,
          requiresCheckpointScan: false,
          exposedCount: 0,
        },
      });

      return NextResponse.json({
        ok: true,
        exposedCount: 0,
        autoDqPendingCount: 0,
        autoDqRemoved: 0,
        exemptCount: 0,
        revealTriggered: Boolean(revealSummary),
        activeReveal: revealSummary,
        message: `Blackout Wave ${wave.waveNumber} ended — signals dark (no checkpoint penalties).`,
      });
    }

    const allSnap = await db.collection('players_admin').get();
    const byId = new Map<string, PlayerAdminDoc>();
    const alivePlayers: PlayerAdminDoc[] = [];

    for (const d of allSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      byId.set(p.playerId, p);
      if (p.status === 'ALIVE') alivePlayers.push(p);
    }

    const checkedSet = new Set(wave.checkedInPlayerIds);
    const threshold =
      state.autoDqAfterMissedWaves !== undefined
        ? state.autoDqAfterMissedWaves
        : DEFAULT_AUTO_DQ_MISSED_WAVES;
    const actionMode = state.missedWaveActionMode ?? 'PREVIEW_CONFIRM';

    const esc = planWaveCloseEscalation({
      alivePlayers,
      checkedInPlayerIds: checkedSet,
      waveNumber: wave.waveNumber,
      autoDqAfterMissedWaves: threshold,
    });

    const batch = db.batch();

    // 1. Checked-in players reset consecutive missed counter
    for (const id of esc.checkedInIds) {
      batch.update(db.collection('players_admin').doc(id), {
        consecutiveMissedWaves: 0,
        autoDqPending: false,
        updatedAtMs: nowMs,
      });
    }

    // 2. First-miss campers (plus PREVIEW_CONFIRM 2nd-miss flagged pending) get sector ping
    const pingTargets = [...esc.exposeOnly, ...(actionMode === 'PREVIEW_CONFIRM' ? esc.escalateDq : [])];
    const pendingSet = new Set(
      actionMode === 'PREVIEW_CONFIRM' ? esc.escalateDq.map((c) => c.playerId) : []
    );

    for (const camper of pingTargets) {
      const player = byId.get(camper.playerId);
      if (!player) continue;

      const sectorName = camper.lastSectorId
        ? sectorMap.get(camper.lastSectorId)?.name ?? 'Sector Unreported — Last Active Near Check-In'
        : 'Sector Unreported — Last Active Near Check-In';

      batch.update(db.collection('players_admin').doc(player.playerId), {
        isPingExposed: true,
        exposedAtMs: nowMs,
        consecutiveMissedWaves: camper.consecutiveMissedWaves,
        autoDqPending: pendingSet.has(player.playerId),
        updatedAtMs: nowMs,
      });

      if (player.uid) {
        batch.set(
          db.collection('players_private').doc(player.uid),
          { isSelfPingExposed: true, updatedAtMs: nowMs },
          { merge: true }
        );
      }

      if (player.hunterId) {
        const hunter = byId.get(player.hunterId);
        if (hunter?.uid && hunter.status === 'ALIVE') {
          batch.set(
            db.collection('players_private').doc(hunter.uid),
            {
              target: {
                displayName: player.displayName,
                publicCode: player.publicCode || `BLK-${String(player.badgeNumber).padStart(3, '0')}`,
                branch: player.branch,
                year: player.year,
                avatarInitials: player.displayName
                  .trim()
                  .split(/\s+/)
                  .map((s) => s[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase(),
                badgeNumber: player.badgeNumber,
                lastKnownPing: {
                  sectorId: camper.lastSectorId,
                  sectorName,
                  pingedAtMs: nowMs,
                  reason: 'MISSED_WAVE',
                },
              },
              updatedAtMs: nowMs,
            },
            { merge: true }
          );
        }
      }
    }

    const exposedAllIds = [...esc.exposeOnly, ...esc.escalateDq].map((c) => c.playerId);

    batch.update(waveRef, {
      status: 'CLOSED',
      closedAtMs: nowMs,
      exposedPlayerIds: exposedAllIds,
      exposedCount: exposedAllIds.length,
    });

    batch.set(
      gameStateRef(),
      {
        activeWave: {
          ...state.activeWave,
          status: 'CLOSED',
          exposedCount: exposedAllIds.length,
          checkedInCount: wave.checkedInPlayerIds.length,
        },
        nextWaveScheduledAtMs,
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    await batch.commit();
    invalidateCache(CACHE_KEYS.GAME_STATE);

    // 3. In AUTO_DQ mode, remove 2-wave violators cleanly inside sequential atomic transactions
    let autoDqRemoved = 0;
    if (actionMode === 'AUTO_DQ' && esc.escalateDq.length > 0) {
      for (const violator of esc.escalateDq) {
        const done = await db.runTransaction(async (tx) => {
          const gsRef = gameStateRef();
          const gsSnap = await tx.get(gsRef);
          const gs = gsSnap.data() as GameStatePublic;
          const targetRef = db.collection('players_admin').doc(violator.playerId);
          const tSnap = await tx.get(targetRef);
          if (!tSnap.exists) return false;
          const target = tSnap.data() as PlayerAdminDoc;
          if (target.status !== 'ALIVE') return false;

          const allS = await tx.get(db.collection('players_admin'));
          const allP = allS.docs.map((d) => d.data() as PlayerAdminDoc);
          const aliveCnt = allP.filter((p) => p.status === 'ALIVE').length;
          const bridge = planPlayerRemovalBridge(target, aliveCnt, gs.phase);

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
            isPingExposed: false,
            consecutiveMissedWaves: violator.consecutiveMissedWaves,
            autoDqPending: false,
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

          const nextAll = allP.map((p) => {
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
            const nextT =
              updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId
                ? updatedNext
                : null;
            writePrivatePlayerInTx(
              tx,
              composePlayerPrivateDoc({
                player: updatedPrev,
                target: nextT,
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
        if (done) autoDqRemoved++;
      }

      if (autoDqRemoved > 0) {
        invalidateCache(CACHE_KEYS.GAME_STATE);
        await writeAuditLog({
          action: 'TWO_WAVE_AUTO_DQ',
          actorRole: 'ADMIN',
          actorId: auth.user.uid,
          actorLabel: auth.user.email || 'Admin',
          metadata: { waveNumber: wave.waveNumber, autoDqRemoved },
        });
      }
    }

    await addPublicEvent(
      {
        type: 'WAVE_END',
        waveNumber: wave.waveNumber,
        message:
          exposedAllIds.length > 0
            ? `BLACKOUT WAVE ${wave.waveNumber} CLOSED — ${exposedAllIds.length} operative(s) missed check-in.${autoDqRemoved > 0 ? ` ${autoDqRemoved} auto-DQ'd for repeat miss.` : ' Sector pings dispatched to assigned hunters.'}`
            : `BLACKOUT WAVE ${wave.waveNumber} CLOSED — All active operatives checked in.`,
        attributionState: state.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'WAVE_CLOSED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        waveId: wave.waveId,
        waveNumber: wave.waveNumber,
        checkedInCount: wave.checkedInPlayerIds.length,
        exposedCount: exposedAllIds.length,
        exemptCount: esc.exemptIds.length,
        autoDqPendingCount: actionMode === 'PREVIEW_CONFIRM' ? esc.escalateDq.length : 0,
        autoDqRemoved,
      },
    });

    let revealSummary = null;
    if (gpsSettings.gpsEnabled && gpsSettings.autoRevealAfterWave) {
      revealSummary = await triggerGlobalRevealAndSweep({
        triggeredBy: 'WAVE_CLOSE',
        waveNumber: wave.waveNumber,
        actorId: auth.user.uid,
        actorLabel: auth.user.email || 'Admin',
        nowMs,
      });
    } else {
      await sweepExpiredLiveness({
        triggerSource: 'WAVE_CLOSE',
        settings: gpsSettings,
        actorId: auth.user.uid,
        actorLabel: auth.user.email || 'Admin',
        nowMs,
      }).catch(() => undefined);
    }

    return NextResponse.json({
      ok: true,
      exposedCount: exposedAllIds.length,
      autoDqPendingCount: actionMode === 'PREVIEW_CONFIRM' ? esc.escalateDq.length : 0,
      autoDqRemoved,
      exemptCount: esc.exemptIds.length,
      revealTriggered: Boolean(revealSummary),
      activeReveal: revealSummary,
      message:
        actionMode === 'PREVIEW_CONFIRM' && esc.escalateDq.length > 0
          ? `Wave ${wave.waveNumber} closed: ${exposedAllIds.length} exposed, ${esc.escalateDq.length} flagged for 2-wave DQ review.`
          : `Wave ${wave.waveNumber} closed. ${exposedAllIds.length} missed check-in(s) processed.${revealSummary ? ` Global Reveal live (${revealSummary.durationSeconds}s).` : ''}`,
    });
  } catch (err) {
    console.error('[api/admin/waves/close]', err);
    return NextResponse.json({ error: 'Failed to close Blackout Wave.' }, { status: 500 });
  }
}
