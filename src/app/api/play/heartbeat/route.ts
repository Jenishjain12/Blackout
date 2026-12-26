import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { playHeartbeatSchema } from '@/lib/validation';
import { DEFAULT_GPS_SETTINGS, TAG_ALLOWED_PHASES } from '@/lib/constants';
import { getLocationStore } from '@/lib/location-store';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import {
  classifyPlayerLiveness,
  eliminateForLivenessTimeout,
  planGpsOffTimer,
} from '@/lib/liveness-watchdog';
import { getCachedGameState } from '@/lib/server-game';
import type { LivenessClientEvent, LivenessGpsHealth, LivenessStateMirror } from '@/types/game';

/**
 * Authenticated keepalive heartbeat & visibility/GPS-error beacon endpoint.
 * INVARIANTS:
 *  - Uses `verifyPlayerWithDeviceSession` (Firebase ID token + `httpOnly` device cookie).
 *  - NEVER clears an active `GPS_OFF` timer (only a real `hasFix: true` GPS upload clears it!).
 *  - If caller ALREADY passed their 5-min limit + grace before reconnecting, eliminates immediately.
 *  - Only writes to `players_admin` when `livenessState` or `gpsOffExpiresAtMs` actually flips!
 */
export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, 4 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = playHeartbeatSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid heartbeat payload.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const { event, gpsPermissionState } = parsed.data;
  const isHideBeacon = event === 'PAGE_HIDDEN' || event === 'PAGE_CLOSED';

  const limitRes = await checkFirestoreRateLimit({
    routeKey: isHideBeacon ? 'play_hb_hide' : 'play_hb_uid',
    identity: auth.user.uid,
    limit: 1,
    windowMs: isHideBeacon ? 3_000 : 10_000,
    nowMs,
  });
  if (!limitRes.allowed) {
    return rateLimit429Response(
      `Heartbeat throttled — retry in ${limitRes.retryAfterSeconds}s.`,
      limitRes.retryAfterSeconds
    );
  }

  const db = getAdminDb();
  const player = auth.player;

  const [settings, gs, prevLoc] = await Promise.all([
    getOrInitGpsSettings(),
    getCachedGameState(),
    getLocationStore().getPlayerLocation(player.playerId),
  ]);

  const activeHunt =
    player.status === 'ALIVE' &&
    TAG_ALLOWED_PHASES.has(gs.phase) &&
    settings.livenessWatchdogEnabled !== false;

  // Anti-dodge: check if player ALREADY exceeded 5m + grace before this heartbeat arrived
  if (activeHunt && prevLoc) {
    const cls = classifyPlayerLiveness({
      loc: prevLoc,
      player,
      settings,
      phase: gs.phase,
      serverNow: nowMs,
    });
    if (cls.isExpired && cls.activeCountdownType) {
      if ((settings.livenessEnforcementMode ?? 'AUTO_ELIMINATE') === 'AUTO_ELIMINATE') {
        await eliminateForLivenessTimeout({
          playerId: player.playerId,
          reason: cls.activeCountdownType,
          lastSeenAtMs: prevLoc.lastSeenAtMs ?? prevLoc.serverUpdatedAtMs ?? null,
          triggerSource: 'LATE_RECONNECT',
          nowMs,
        });
        return NextResponse.json({
          ok: false,
          eliminated: true,
          eliminationReason: cls.activeCountdownType,
          serverNow: nowMs,
        });
      }
      await db.collection('players_admin').doc(player.playerId).set(
        {
          pendingLivenessReview: true,
          pendingLivenessReason: cls.activeCountdownType,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }
  }

  // Compute next GPS health & timer (NEVER clears active GPS_OFF!)
  let nextGpsHealth: LivenessGpsHealth = prevLoc?.gpsHealth ?? 'OK';
  let nextGpsOffStartedAtMs = prevLoc?.gpsOffStartedAtMs ?? null;
  let nextGpsOffExpiresAtMs = prevLoc?.gpsOffExpiresAtMs ?? null;
  let nextClientEvent: LivenessClientEvent =
    event === 'PAGE_HIDDEN'
      ? 'PAGE_HIDDEN'
      : event === 'PAGE_CLOSED'
        ? 'PAGE_CLOSED'
        : event === 'GPS_DENIED' || event === 'GPS_UNAVAILABLE'
          ? 'GPS_ERROR'
          : 'HEARTBEAT';
  let nextPageHiddenAtMs = prevLoc?.pageHiddenAtMs ?? null;

  if (event === 'PAGE_HIDDEN' || event === 'PAGE_CLOSED') {
    nextPageHiddenAtMs = nowMs;
  } else if (event === 'APP_RESUME' || event === 'HEARTBEAT') {
    nextPageHiddenAtMs = null;
  }

  if (event === 'GPS_DENIED' || gpsPermissionState === 'DENIED') {
    nextGpsHealth = 'PERMISSION_DENIED';
    const plan = planGpsOffTimer({
      loc: prevLoc,
      timeoutSeconds: settings.gpsOffTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.gpsOffTimeoutSeconds,
      reentryCooldownSeconds:
        settings.livenessReentryCooldownSeconds ?? DEFAULT_GPS_SETTINGS.livenessReentryCooldownSeconds,
      nowMs,
    });
    nextGpsOffStartedAtMs = plan.gpsOffStartedAtMs;
    nextGpsOffExpiresAtMs = plan.gpsOffExpiresAtMs;
  } else if (event === 'GPS_UNAVAILABLE') {
    nextGpsHealth = nextGpsHealth === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'POSITION_UNAVAILABLE';
    const plan = planGpsOffTimer({
      loc: prevLoc,
      timeoutSeconds: settings.gpsOffTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.gpsOffTimeoutSeconds,
      reentryCooldownSeconds:
        settings.livenessReentryCooldownSeconds ?? DEFAULT_GPS_SETTINGS.livenessReentryCooldownSeconds,
      nowMs,
    });
    nextGpsOffStartedAtMs = plan.gpsOffStartedAtMs;
    nextGpsOffExpiresAtMs = plan.gpsOffExpiresAtMs;
  }

  // Merge strictly into player_locations/{playerId} (zero overwrite of lat/lng or replayTrail)
  await db.collection('player_locations').doc(player.playerId).set(
    {
      playerId: player.playerId,
      lastSeenAtMs: nowMs,
      serverUpdatedAtMs: prevLoc?.serverUpdatedAtMs ?? nowMs,
      gpsHealth: nextGpsHealth,
      lastClientEvent: nextClientEvent,
      pageHiddenAtMs: nextPageHiddenAtMs,
      gpsOffStartedAtMs: nextGpsOffStartedAtMs,
      gpsOffExpiresAtMs: nextGpsOffExpiresAtMs,
      isDemo: Boolean(player.isDemo),
    },
    { merge: true }
  );

  // Derive desired mirror state; write `players_admin` & `players_private` ONLY on state transitions!
  const isExempt = Boolean(player.livenessExemptUntilMs && player.livenessExemptUntilMs > nowMs);
  const desiredState: LivenessStateMirror = isExempt
    ? 'EXEMPT'
    : nextGpsHealth !== 'OK' || (nextGpsOffExpiresAtMs && nextGpsOffExpiresAtMs > 0)
      ? 'GPS_OFF'
      : event === 'PAGE_HIDDEN' || event === 'PAGE_CLOSED'
        ? 'APP_CLOSED'
        : 'ONLINE_ACTIVE';

  const prevState = player.livenessState ?? 'ONLINE_ACTIVE';
  const prevGpsExp = player.gpsOffExpiresAtMs ?? null;
  if (desiredState !== prevState || nextGpsOffExpiresAtMs !== prevGpsExp) {
    const batch = db.batch();
    batch.set(
      db.collection('players_admin').doc(player.playerId),
      {
        livenessState: desiredState,
        gpsOffExpiresAtMs: nextGpsOffExpiresAtMs,
        ...(event === 'GPS_DENIED' ? { gpsPermissionState: 'DENIED' } : {}),
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    if (player.uid) {
      batch.set(
        db.collection('players_private').doc(player.uid),
        {
          liveness: {
            state: desiredState,
            gpsOffExpiresAtMs: nextGpsOffExpiresAtMs,
            lastServerSeenAtMs: nowMs,
            exemptUntilMs: isExempt ? player.livenessExemptUntilMs ?? null : null,
            recoveryMessage:
              desiredState === 'GPS_OFF'
                ? 'Location is off — turn on GPS and allow browser access to stay alive.'
                : null,
          },
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }
    await batch.commit();
  }

  return NextResponse.json({
    ok: true,
    livenessState: desiredState,
    gpsOffExpiresAtMs: nextGpsOffExpiresAtMs,
    eliminated: false,
    eliminationReason: null,
    serverNow: nowMs,
  });
}
