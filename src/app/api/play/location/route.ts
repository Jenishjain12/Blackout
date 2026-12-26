import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { playLocationSchema } from '@/lib/validation';
import { GPS_PRESET_CONFIG, TAG_ALLOWED_PHASES } from '@/lib/constants';
import {
  classifyPlayerLiveness,
  eliminateForLivenessTimeout,
  planGpsOffTimer,
  planLivenessRecovery,
  recordLivenessFlapAnomaly,
} from '@/lib/liveness-watchdog';
import {
  computeNextYellowTimer,
  evaluateConcentricZones,
  evaluatePlayerZones,
  evaluateSafeZoneViolations,
  evaluateTeleportSpoof,
  haversineMeters,
  isValidCoordinate,
} from '@/lib/geofence';
import {
  eliminateForYellowTimeout,
} from '@/lib/yellow-zone-service';
import { computeValidatedDistanceDelta } from '@/lib/awards';
import {
  appendAndCapTrail,
  encodePoint,
  shouldAppendTrailSample,
  TRAIL_FLAG_RESTRICTED,
  TRAIL_FLAG_SAFE_ZONE_EXEMPT,
  TRAIL_FLAG_WAVE_ACTIVE,
} from '@/lib/replay-compiler';
import {
  eliminateForSafeZone,
  recordDeduplicatedSafeZoneLowAccAlert,
} from '@/lib/safe-zone-service';
import { getLocationStore } from '@/lib/location-store';
import {
  applyRedZoneLock,
  eliminateForRedZone,
  evaluateTeleportAndSaveAnomaly,
  getAllGeoZones,
  getOrInitGpsSettings,
  releaseRedZoneLock,
  resolveRedZoneTransition,
} from '@/lib/gps-service';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import { getCachedGameState, getSectorMap } from '@/lib/server-game';
import { redactForLog } from '@/lib/env';
import type { PlayerLocationDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = playLocationSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid GPS payload.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const db = getAdminDb();
  const player = auth.player;

  // Handle explicit permission denied notification cleanly without rate-locking
  if (parsed.data.permissionState === 'DENIED') {
    const [settings, prevLoc] = await Promise.all([
      getOrInitGpsSettings(),
      getLocationStore().getPlayerLocation(player.playerId),
    ]);
    const plan = planGpsOffTimer({
      loc: prevLoc,
      timeoutSeconds: settings.gpsOffTimeoutSeconds ?? 300,
      reentryCooldownSeconds: settings.livenessReentryCooldownSeconds ?? 60,
      nowMs,
    });
    const prevDenied = player.gpsPermissionState === 'DENIED';
    const prevLiveness = player.livenessState ?? 'ONLINE_ACTIVE';
    const batch = db.batch();
    batch.set(
      db.collection('player_locations').doc(player.playerId),
      {
        playerId: player.playerId,
        lastSeenAtMs: nowMs,
        serverUpdatedAtMs: prevLoc?.serverUpdatedAtMs ?? nowMs,
        gpsHealth: 'PERMISSION_DENIED',
        lastClientEvent: 'GPS_ERROR',
        gpsOffStartedAtMs: plan.gpsOffStartedAtMs,
        gpsOffExpiresAtMs: plan.gpsOffExpiresAtMs,
        isDemo: Boolean(player.isDemo),
      },
      { merge: true }
    );
    if (!prevDenied || prevLiveness !== 'GPS_OFF' || player.gpsOffExpiresAtMs !== plan.gpsOffExpiresAtMs) {
      batch.set(
        db.collection('players_admin').doc(player.playerId),
        {
          gpsPermissionState: 'DENIED',
          livenessState: 'GPS_OFF',
          gpsOffExpiresAtMs: plan.gpsOffExpiresAtMs,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }
    await batch.commit();
    if (!prevDenied && player.status === 'ALIVE') {
      await recordAnomalyAlert({
        type: 'GPS_PERMISSION_REVOKED',
        severity: 'MEDIUM',
        summary: `${player.displayName} denied or revoked browser GPS permission.`,
        playerIds: [player.playerId],
        playerNames: [player.displayName],
        metadata: {},
      });
    }
    return NextResponse.json({
      ok: true,
      gpsStatus: 'PERMISSION_DENIED',
      isRestricted: Boolean(player.isRestricted),
      restriction: player.restriction ?? null,
      insideSafeZone: false,
      liveness: {
        state: 'GPS_OFF',
        gpsOffExpiresAtMs: plan.gpsOffExpiresAtMs,
        lastServerSeenAtMs: nowMs,
      },
      nextUploadAfterSeconds: 30,
      serverNowMs: nowMs,
    });
  }

  const { lat, lng, accuracyMeters, headingDeg, speedMps, clientTimestamp } = parsed.data;
  if (
    lat === undefined ||
    lng === undefined ||
    accuracyMeters === undefined ||
    !isValidCoordinate({ lat, lng })
  ) {
    return NextResponse.json(
      { error: 'Valid latitude, longitude, and accuracyMeters are required.' },
      { status: 400 }
    );
  }

  // Adaptive rate limit: allow 1 upload / 2.5s during active Yellow escape, 5s otherwise
  const isYellowActive = Boolean(player.yellowZoneState?.active);
  const limitRes = await checkFirestoreRateLimit({
    routeKey: 'play_location_uid',
    identity: auth.user.uid,
    limit: 1,
    windowMs: isYellowActive ? 2_500 : 5_000,
    nowMs,
  });
  if (!limitRes.allowed) {
    return rateLimit429Response(
      `Location update throttled — retry in ${limitRes.retryAfterSeconds}s.`,
      limitRes.retryAfterSeconds
    );
  }

  try {
    const [settings, gs, zones, sectorMap, prevLoc] = await Promise.all([
      getOrInitGpsSettings(),
      getCachedGameState(),
      getAllGeoZones(),
      getSectorMap(),
      getLocationStore().getPlayerLocation(player.playerId),
    ]);

    const preset =
      GPS_PRESET_CONFIG[settings.trackingPreset] ?? GPS_PRESET_CONFIG.SPARK_SAVER_60S;

    // Anti-dodge: if caller ALREADY passed their 5-min liveness limit + grace, eliminate NOW!
    if (
      player.status === 'ALIVE' &&
      TAG_ALLOWED_PHASES.has(gs.phase) &&
      settings.livenessWatchdogEnabled !== false &&
      prevLoc
    ) {
      const preCls = classifyPlayerLiveness({
        loc: prevLoc,
        player,
        settings,
        phase: gs.phase,
        serverNow: nowMs,
      });
      if (preCls.isExpired && preCls.activeCountdownType) {
        if ((settings.livenessEnforcementMode ?? 'AUTO_ELIMINATE') === 'AUTO_ELIMINATE') {
          await eliminateForLivenessTimeout({
            playerId: player.playerId,
            reason: preCls.activeCountdownType,
            lastSeenAtMs: prevLoc.lastSeenAtMs ?? prevLoc.serverUpdatedAtMs ?? null,
            triggerSource: 'LATE_RECONNECT',
            nowMs,
          });
          return NextResponse.json({
            ok: false,
            eliminated: true,
            eliminationReason: preCls.activeCountdownType,
            serverNowMs: nowMs,
          });
        }
      }
    }

    if (!settings.gpsEnabled) {
      return NextResponse.json({
        ok: true,
        gpsStatus: 'OK',
        isRestricted: Boolean(player.isRestricted),
        restriction: player.restriction ?? null,
        insideSafeZone: false,
        nextUploadAfterSeconds: preset.uploadIntervalSec,
        serverNowMs: nowMs,
      });
    }

    const lockedSectorIds = new Set(
      Array.from(sectorMap.values())
        .filter((s) => s.status === 'LOCKED')
        .map((s) => s.id)
    );

    const evalRes = evaluatePlayerZones({
      point: { lat, lng },
      accuracyMeters,
      zones,
      lockedSectorIds,
      maxAllowedAccuracyMeters: settings.maxAllowedAccuracyMeters,
      redZoneEdgeBufferMeters: settings.redZoneEdgeBufferMeters,
    });

    const enforcePhase =
      player.status === 'ALIVE' && TAG_ALLOWED_PHASES.has(gs.phase);
    const isExempt = Boolean(
      player.safeZoneExemptUntilMs && player.safeZoneExemptUntilMs > nowMs
    );

    // 1. Safe Zone immediate elimination check (ONLY during active hunting phases & non-exempt!)
    if (enforcePhase && !isExempt) {
      const szEval = evaluateSafeZoneViolations({
        point: { lat, lng },
        accuracyMeters,
        zones,
        globalSafeZonePolicy: settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY',
        safeZoneMaxAccuracyMeters: settings.safeZoneMaxAccuracyMeters ?? 25,
        safeZoneEdgeBufferMeters: settings.safeZoneEdgeBufferMeters ?? 3,
        lockedSectorIds,
      });

      if (szEval.lowAccuracyZoneHit) {
        await recordDeduplicatedSafeZoneLowAccAlert({
          playerId: player.playerId,
          playerName: player.displayName,
          zoneId: szEval.lowAccuracyZoneHit.zoneId,
          zoneName: szEval.lowAccuracyZoneHit.zoneName,
          accuracyMeters,
          nowMs,
        });
      }

      if (szEval.enforcedHits.length > 0) {
        const hit = szEval.enforcedHits[0];
        const nextHits = (player.consecutiveSafeZoneViolationHits ?? 0) + 1;
        const hitsReq = settings.safeZoneLiveHitsRequired ?? 1;

        if (hit.effectivePolicy === 'ELIMINATE_IMMEDIATELY' && nextHits >= hitsReq) {
          await eliminateForSafeZone({
            playerId: player.playerId,
            zoneId: hit.zoneId,
            zoneName: hit.zoneName,
            lat,
            lng,
            accuracyMeters: Math.round(accuracyMeters),
            triggerSource: 'LIVE_PING',
            actorRole: 'SYSTEM',
            actorId: auth.user.uid,
            actorLabel: 'Safe Zone Engine',
            nowMs,
          });
          return NextResponse.json({
            ok: true,
            gpsStatus: 'OK',
            eliminated: true,
            eliminationReason: 'SAFE_ZONE_VIOLATION',
            zoneName: hit.zoneName,
            accuracyMeters: Math.round(accuracyMeters),
            serverNowMs: nowMs,
          });
        }

        if (hit.effectivePolicy === 'LOCK_UNTIL_RELEASE' && nextHits >= hitsReq && !player.isRestricted) {
          const restr = {
            zoneId: hit.zoneId,
            zoneName: hit.zoneName,
            triggeredAtMs: nowMs,
            triggerSource: 'LIVE_PING' as const,
            accuracyMeters: Math.round(accuracyMeters),
            appealStatus: 'NONE' as const,
          };
          await applyRedZoneLock({
            playerId: player.playerId,
            restriction: restr,
            actorRole: 'SYSTEM',
            actorId: auth.user.uid,
            actorLabel: 'Safe Zone Engine',
            nowMs,
          });
          return NextResponse.json({
            ok: true,
            gpsStatus: 'OK',
            isRestricted: true,
            restriction: restr,
            insideSafeZone: true,
            nextUploadAfterSeconds: preset.uploadIntervalSec,
            serverNowMs: nowMs,
          });
        }

        await db.collection('players_admin').doc(player.playerId).set(
          { consecutiveSafeZoneViolationHits: nextHits, updatedAtMs: nowMs },
          { merge: true }
        );
      } else if ((player.consecutiveSafeZoneViolationHits ?? 0) > 0 && szEval.accuracyAccepted) {
        await db.collection('players_admin').doc(player.playerId).set(
          { consecutiveSafeZoneViolationHits: 0, updatedAtMs: nowMs },
          { merge: true }
        );
      }
    }

    const transition = enforcePhase
      ? resolveRedZoneTransition({
          currentRestricted: Boolean(player.isRestricted),
          consecutiveRedZoneHits: prevLoc?.consecutiveRedZoneHits ?? 0,
          consecutiveSafeHits: prevLoc?.consecutiveSafeHits ?? 0,
          firstEnteredRedZoneAtMs: prevLoc?.firstEnteredRedZoneAtMs ?? null,
          evalResult: evalRes,
          hitsRequired: settings.redZoneConsecutiveHitsRequired,
          graceSeconds: settings.redZoneGraceSeconds,
          globalEnforcementMode: settings.redZoneEnforcementMode,
          releaseMode: settings.restrictionReleaseMode,
          nowMs,
        })
      : {
          action: 'NONE' as const,
          nextRedHits: 0,
          nextSafeHits: 0,
          nextFirstEnteredAtMs: null,
          primaryViolation: null,
        };

    const distMeters = prevLoc
      ? Math.round(haversineMeters(prevLoc, { lat, lng }))
      : 0;
    const dtSec = prevLoc
      ? Math.max(1, (nowMs - prevLoc.serverUpdatedAtMs) / 1000)
      : 1;
    const impliedSpeed = prevLoc ? Math.round((distMeters / dtSec) * 10) / 10 : 0;

    // Piggyback quantized replay breadcrumb onto this SAME write (0 extra writes!)
    let nextReplayTrail = prevLoc?.replayTrail ?? [];
    let nextLastSampleAtMs = prevLoc?.lastReplaySampleAtMs ?? null;
    const replayPhaseOk = gs.phase !== 'LOBBY' && gs.phase !== 'PAUSED' && gs.phase !== 'ENDED';
    if (
      replayPhaseOk &&
      evalRes.accuracyAccepted &&
      shouldAppendTrailSample({
        preset: settings.trackingPreset,
        isFinale1v1: gs.phase === 'FINALE_1V1',
        lastSampleAtMs: nextLastSampleAtMs,
        nowMs,
        movedMeters: distMeters,
        isCriticalEvent: transition.action === 'RESTRICT_LOCK' || transition.action === 'ELIMINATE',
      })
    ) {
      const startRef = gs.gameStartedAtMs ?? nowMs;
      let flags = 0;
      if (gs.activeWave?.status === 'ACTIVE') flags |= TRAIL_FLAG_WAVE_ACTIVE;
      if (player.isRestricted || transition.action === 'RESTRICT_LOCK') flags |= TRAIL_FLAG_RESTRICTED;
      if (isExempt) flags |= TRAIL_FLAG_SAFE_ZONE_EXEMPT;
      nextReplayTrail = appendAndCapTrail(
        nextReplayTrail,
        encodePoint((nowMs - startRef) / 1000, lat, lng, flags)
      );
      nextLastSampleAtMs = nowMs;
    }

    // Valid GPS fix (`accuracyMeters <= 100`) cleanly clears GPS_OFF / OFFLINE timers
    const recovery =
      accuracyMeters <= 100
        ? planLivenessRecovery({ loc: prevLoc, settings, nowMs })
        : {
            wasRecovering: false,
            lastLivenessRecoveredAtMs: prevLoc?.lastLivenessRecoveredAtMs ?? null,
            lastLivenessRemainingMs: prevLoc?.lastLivenessRemainingMs ?? null,
            livenessFlapCount: prevLoc?.livenessFlapCount ?? 0,
            shouldEmitFlapAlert: false,
          };

    const clearsTimer = accuracyMeters <= 100;
    const nextLoc: PlayerLocationDoc = {
      playerId: player.playerId,
      lat,
      lng,
      accuracyMeters: Math.round(accuracyMeters),
      headingDeg: headingDeg ?? null,
      speedMps: speedMps ?? null,
      clientTimestampMs: clientTimestamp ?? nowMs,
      serverUpdatedAtMs: nowMs,
      insideZoneIds: evalRes.violatedZones.map((v) => v.zoneId),
      insideSafeZoneIds: evalRes.insideSafeZoneIds,
      consecutiveRedZoneHits: transition.nextRedHits,
      firstEnteredRedZoneAtMs: transition.nextFirstEnteredAtMs,
      consecutiveSafeHits: transition.nextSafeHits,
      lastAccuracyAccepted: evalRes.accuracyAccepted,
      lastDistanceJumpMeters: distMeters,
      lastSpeedMps: impliedSpeed,
      gpsStatus: evalRes.gpsStatus,
      replayTrail: nextReplayTrail,
      lastReplaySampleAtMs: nextLastSampleAtMs,
      lastSeenAtMs: nowMs,
      gpsHealth: clearsTimer ? 'OK' : prevLoc?.gpsHealth ?? 'OK',
      lastClientEvent: recovery.wasRecovering ? 'RECOVERED' : 'PING_OK',
      pageHiddenAtMs: clearsTimer ? null : prevLoc?.pageHiddenAtMs ?? null,
      gpsOffStartedAtMs: clearsTimer ? null : prevLoc?.gpsOffStartedAtMs ?? null,
      gpsOffExpiresAtMs: clearsTimer ? null : prevLoc?.gpsOffExpiresAtMs ?? null,
      offlineTimerFrozenRemainingMs: clearsTimer ? null : prevLoc?.offlineTimerFrozenRemainingMs ?? null,
      gpsOffTimerFrozenRemainingMs: clearsTimer ? null : prevLoc?.gpsOffTimerFrozenRemainingMs ?? null,
      lastLivenessRecoveredAtMs: recovery.lastLivenessRecoveredAtMs,
      lastLivenessRemainingMs: recovery.lastLivenessRemainingMs,
      livenessFlapCount: recovery.livenessFlapCount,
      isDemo: Boolean(player.isDemo),
    };

    await getLocationStore().upsertPlayerLocation(nextLoc);

    // Zero extra players_admin writes on healthy repeat ONLINE_ACTIVE pings!
    const needsLivenessAdminSync =
      clearsTimer &&
      ((player.livenessState && player.livenessState !== 'ONLINE_ACTIVE' && player.livenessState !== 'EXEMPT') ||
        Boolean(player.gpsOffExpiresAtMs) ||
        Boolean(player.pendingLivenessReview));

    if (player.gpsPermissionState !== 'GRANTED' || needsLivenessAdminSync) {
      await db.collection('players_admin').doc(player.playerId).set(
        {
          gpsPermissionState: 'GRANTED',
          ...(needsLivenessAdminSync
            ? {
                livenessState:
                  player.livenessExemptUntilMs && player.livenessExemptUntilMs > nowMs
                    ? 'EXEMPT'
                    : 'ONLINE_ACTIVE',
                gpsOffExpiresAtMs: null,
                pendingLivenessReview: false,
                pendingLivenessReason: null,
              }
            : {}),
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      if (needsLivenessAdminSync && player.uid) {
        await db.collection('players_private').doc(player.uid).set(
          {
            liveness: {
              state:
                player.livenessExemptUntilMs && player.livenessExemptUntilMs > nowMs
                  ? 'EXEMPT'
                  : 'ONLINE_ACTIVE',
              gpsOffExpiresAtMs: null,
              lastServerSeenAtMs: nowMs,
              exemptUntilMs:
                player.livenessExemptUntilMs && player.livenessExemptUntilMs > nowMs
                  ? player.livenessExemptUntilMs
                  : null,
              recoveryMessage: recovery.wasRecovering
                ? 'Signal & Location restored — timer cleared.'
                : null,
            },
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
      }
    }

    if (recovery.shouldEmitFlapAlert) {
      await recordLivenessFlapAnomaly({
        playerId: player.playerId,
        playerName: player.displayName,
        flapCount: recovery.livenessFlapCount,
        nowMs,
      });
    }

    // Non-blocking teleport / mock-GPS check + distance accumulator (0 extra collections!)
    const teleportCheck = evaluateTeleportSpoof({
      prev: prevLoc,
      next: nextLoc,
      thresholdMps: settings.teleportSpeedThresholdMps,
    });
    if (teleportCheck.suspicious) {
      await evaluateTeleportAndSaveAnomaly(
        prevLoc,
        nextLoc,
        player.displayName,
        settings.teleportSpeedThresholdMps
      );
      await db.collection('players_admin').doc(player.playerId).set(
        { gpsSpoofFlagged: true, updatedAtMs: nowMs },
        { merge: true }
      );
    } else {
      const deltaRes = computeValidatedDistanceDelta({
        phase: gs.phase,
        isRestricted: Boolean(player.isRestricted),
        isExempt,
        accuracyMeters,
        isTeleportSuspicious: false,
        prev: player.lastAcceptedGeoPoint ?? null,
        next: { lat, lng, atMs: nowMs },
      });
      if (deltaRes.accepted) {
        await db.collection('players_admin').doc(player.playerId).set(
          {
            totalDistanceMeters: Math.round(((player.totalDistanceMeters ?? 0) + deltaRes.deltaMeters) * 10) / 10,
            lastAcceptedGeoPoint: { lat, lng, atMs: nowMs },
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
      }
    }

    let isRestrictedNow = Boolean(player.isRestricted);
    let restrictionNow = player.restriction ?? null;
    let yellowZoneNow = player.yellowZoneState ?? null;
    let exitedYellow = false;

    // Evaluate concentric outer YELLOW_ZONE warning buffer & inner core priority
    if (enforcePhase && settings.yellowZonesEnabled !== false) {
      const graceMs = Math.max(0, settings.yellowGraceSeconds ?? 3) * 1000;

      // If existing Yellow timer ALREADY expired (e.g., player toggled Airplane Mode and reconnected!)
      if (
        yellowZoneNow?.active &&
        !yellowZoneNow.frozenRemainingMs &&
        nowMs >= yellowZoneNow.expiresAtMs + graceMs
      ) {
        await eliminateForYellowTimeout({
          playerId: player.playerId,
          zoneId: yellowZoneNow.sourceZoneId,
          zoneName: yellowZoneNow.sourceZoneName,
          accuracyMeters: Math.round(accuracyMeters),
          triggerSource: 'LIVE_PING',
          actorRole: 'SYSTEM',
          actorId: auth.user.uid,
          actorLabel: 'Yellow Zone Engine',
          nowMs,
        });
        return NextResponse.json({
          ok: true,
          gpsStatus: 'OK',
          eliminated: true,
          eliminationReason: 'YELLOW_ZONE_TIMEOUT',
          zoneName: yellowZoneNow.sourceZoneName,
          accuracyMeters: Math.round(accuracyMeters),
          nextUploadAfterSeconds: preset.uploadIntervalSec,
          serverNowMs: nowMs,
        });
      }

      const concentric = evaluateConcentricZones({
        point: { lat, lng },
        accuracyMeters,
        zones,
        lockedSectorIds,
        exemptFromSafeZones: isExempt,
        settings,
      });

      if (concentric.status === 'INNER_BREACH') {
        // Inner core ALWAYS wins over an active Yellow timer!
        if (concentric.effectiveEnforcement === 'ELIMINATE_AND_BRIDGE' || concentric.effectiveEnforcement === 'ELIMINATE_IMMEDIATELY') {
          if (concentric.zoneType === 'SAFE_ZONE') {
            await eliminateForSafeZone({
              playerId: player.playerId,
              zoneId: concentric.zoneId,
              zoneName: concentric.zoneName,
              lat,
              lng,
              accuracyMeters: Math.round(accuracyMeters),
              triggerSource: 'LIVE_PING',
              actorRole: 'SYSTEM',
              actorId: auth.user.uid,
              actorLabel: 'Safe Zone Engine',
              nowMs,
            });
          } else {
            await eliminateForRedZone({
              playerId: player.playerId,
              zoneName: concentric.zoneName,
              triggerSource: 'LIVE_PING',
              actorRole: 'SYSTEM',
              actorId: auth.user.uid,
              actorLabel: 'Red Zone Engine',
              nowMs,
            });
          }
          return NextResponse.json({
            ok: true,
            gpsStatus: 'OK',
            eliminated: true,
            eliminationReason:
              concentric.zoneType === 'SAFE_ZONE'
                ? 'SAFE_ZONE_VIOLATION'
                : 'RED_ZONE_ELIMINATION',
            zoneName: concentric.zoneName,
            accuracyMeters: Math.round(accuracyMeters),
            nextUploadAfterSeconds: preset.uploadIntervalSec,
            serverNowMs: nowMs,
          });
        }
      } else if (concentric.status === 'YELLOW_BUFFER') {
        const baseDur =
          concentric.timerSecondsOverride ?? settings.yellowTimerSeconds ?? 20;
        const timerPlan = computeNextYellowTimer({
          existing: yellowZoneNow,
          lastExitedYellowAtMs: player.lastExitedYellowAtMs,
          lastYellowRemainingMs: player.lastYellowRemainingMs,
          yellowCumulativeMsUsed: player.yellowCumulativeMsUsed,
          baseDurationSeconds: baseDur,
          policy: settings.yellowTimerPolicy ?? 'RESUME_ON_QUICK_REENTRY',
          reentryCooldownSeconds: settings.yellowReentryCooldownSeconds ?? 15,
          nowMs,
        });

        yellowZoneNow = {
          active: true,
          sourceZoneId: concentric.sourceZoneId,
          sourceZoneName: concentric.sourceZoneName,
          sourceZoneType: concentric.sourceZoneType,
          startedAtMs: timerPlan.startedAtMs,
          expiresAtMs: timerPlan.expiresAtMs,
          durationSeconds: timerPlan.durationSeconds,
          frozenRemainingMs: null,
          escapeBearingDeg: concentric.escapeBearingDeg,
          escapeDistanceMeters: concentric.escapeDistanceMeters,
          escapeCardinal: concentric.escapeCardinal,
          accuracyMeters: Math.round(accuracyMeters),
        };

        const nextWarnCount = timerPlan.isNewEntry
          ? (player.yellowWarningsCount ?? 0) + 1
          : player.yellowWarningsCount ?? 0;

        const batch = db.batch();
        batch.set(
          db.collection('players_admin').doc(player.playerId),
          {
            yellowZoneState: yellowZoneNow,
            yellowWarningsCount: nextWarnCount,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        if (player.uid) {
          batch.set(
            db.collection('players_private').doc(player.uid),
            { yellowZoneState: yellowZoneNow, updatedAtMs: nowMs },
            { merge: true }
          );
        }
        await batch.commit();

        if (timerPlan.isNewEntry && nextWarnCount === 4) {
          await recordAnomalyAlert({
            type: 'YELLOW_ZONE_REPEAT_BAIT',
            severity: 'MEDIUM',
            summary: `${player.displayName} entered Yellow Warning Zones ${nextWarnCount} times (possible border stalling).`,
            playerIds: [player.playerId],
            playerNames: [player.displayName],
            metadata: { zoneName: concentric.sourceZoneName, count: nextWarnCount },
          }, nowMs).catch(() => undefined);
        }
      } else if (
        concentric.status === 'CLEAR' &&
        concentric.clearPastYellowHysteresis &&
        yellowZoneNow?.active
      ) {
        const remainingMsAtExit = Math.max(0, yellowZoneNow.expiresAtMs - nowMs);
        const spentMs = Math.max(0, nowMs - yellowZoneNow.startedAtMs);
        yellowZoneNow = null;
        exitedYellow = true;
        const batch = db.batch();
        batch.set(
          db.collection('players_admin').doc(player.playerId),
          {
            yellowZoneState: null,
            lastExitedYellowAtMs: nowMs,
            lastYellowRemainingMs: remainingMsAtExit,
            yellowCumulativeMsUsed: (player.yellowCumulativeMsUsed ?? 0) + spentMs,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        if (player.uid) {
          batch.set(
            db.collection('players_private').doc(player.uid),
            { yellowZoneState: null, updatedAtMs: nowMs },
            { merge: true }
          );
        }
        await batch.commit();
      }
      // Note: LOW_ACCURACY intentionally neither starts nor clears an active Yellow timer!
    }

    if (transition.action === 'RESTRICT_LOCK' && transition.primaryViolation) {
      restrictionNow = {
        zoneId: transition.primaryViolation.zoneId,
        zoneName: transition.primaryViolation.zoneName,
        triggeredAtMs: nowMs,
        triggerSource: 'LIVE_PING',
        accuracyMeters: Math.round(accuracyMeters),
        nearestSafeBearingDeg: transition.primaryViolation.nearestExit.bearingDeg,
        nearestSafeDistanceMeters: transition.primaryViolation.nearestExit.distanceMeters,
        appealStatus: 'NONE',
      };
      await applyRedZoneLock({
        playerId: player.playerId,
        restriction: restrictionNow,
        actorRole: 'SYSTEM',
        actorId: auth.user.uid,
        actorLabel: 'Red Zone Engine',
        nowMs,
      });
      isRestrictedNow = true;
    } else if (transition.action === 'ELIMINATE' && transition.primaryViolation) {
      await eliminateForRedZone({
        playerId: player.playerId,
        zoneName: transition.primaryViolation.zoneName,
        triggerSource: 'LIVE_PING',
        actorRole: 'SYSTEM',
        actorId: auth.user.uid,
        actorLabel: 'Red Zone Engine',
        nowMs,
      });
      isRestrictedNow = false;
      restrictionNow = null;
    } else if (transition.action === 'AUTO_RELEASE') {
      await releaseRedZoneLock({
        playerId: player.playerId,
        actorRole: 'SYSTEM',
        actorId: 'auto-release',
        actorLabel: 'Auto Safe-Return',
        note: '2 consecutive accurate fixes outside all Red Zones.',
        nowMs,
      });
      isRestrictedNow = false;
      restrictionNow = null;
    } else if (isRestrictedNow && restrictionNow && evalRes.violatedZones.length > 0) {
      // Refresh live exit bearing/distance for the player's compass arrow
      const primary = evalRes.violatedZones[0];
      restrictionNow = {
        ...restrictionNow,
        nearestSafeBearingDeg: primary.nearestExit.bearingDeg,
        nearestSafeDistanceMeters: primary.nearestExit.distanceMeters,
      };
    }

    return NextResponse.json({
      ok: true,
      gpsStatus: evalRes.gpsStatus,
      isRestricted: isRestrictedNow,
      restriction: restrictionNow,
      redZoneWarning:
        transition.action === 'WARN_HIT' && transition.primaryViolation
          ? {
              zoneName: transition.primaryViolation.zoneName,
              hitCount: transition.nextRedHits,
              hitsRequired: settings.redZoneConsecutiveHitsRequired,
              exitCardinal: transition.primaryViolation.nearestExit.cardinal,
              exitDistanceMeters: transition.primaryViolation.nearestExit.distanceMeters,
            }
          : null,
      insideSafeZone: evalRes.insideSafeZoneIds.length > 0,
      yellowZone: yellowZoneNow,
      exitedYellow,
      liveness: {
        state: clearsTimer ? 'ONLINE_ACTIVE' : player.livenessState ?? 'ONLINE_ACTIVE',
        gpsOffExpiresAtMs: clearsTimer ? null : prevLoc?.gpsOffExpiresAtMs ?? null,
        lastServerSeenAtMs: nowMs,
        recovered: recovery.wasRecovering,
      },
      nextUploadAfterSeconds: yellowZoneNow?.active ? 3 : preset.uploadIntervalSec,
      serverNowMs: nowMs,
    });
  } catch (err) {
    console.error('[api/play/location]', redactForLog(err));
    return NextResponse.json(
      { error: 'Unable to update GPS location.' },
      { status: 500 }
    );
  }
}
