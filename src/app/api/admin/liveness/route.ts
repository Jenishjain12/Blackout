import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { formatPublicCode } from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import {
  classifyPlayerLiveness,
  sweepExpiredLiveness,
} from '@/lib/liveness-watchdog';
import { getOrInitGameState } from '@/lib/server-game';
import type { PlayerAdminDoc, PlayerLocationDoc } from '@/types/game';

let lastLivenessSweepAtMs = 0;

/**
 * Lightweight Admin liveness health table WITHOUT heavy lat/lng or replayTrail blobs.
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const nowMs = Date.now();
  const settings = await getOrInitGpsSettings();
  if (nowMs - lastLivenessSweepAtMs >= 15_000) {
    lastLivenessSweepAtMs = nowMs;
    await sweepExpiredLiveness({
      triggerSource: 'SWEEP',
      settings,
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      nowMs,
    }).catch(() => undefined);
  }

  const [gs, playersSnap, locDocs] = await Promise.all([
    getOrInitGameState(),
    getAdminDb().collection('players_admin').orderBy('badgeNumber', 'asc').get(),
    getLocationStore().getAllLivenessDocs(),
  ]);

  const locById = new Map<string, Partial<PlayerLocationDoc>>();
  for (const l of locDocs) {
    if (l.playerId) locById.set(l.playerId, l);
  }

  const counts = {
    active: 0,
    gpsOff: 0,
    offline: 0,
    appClosed: 0,
    exempt: 0,
    timedOut: 0,
    pendingReview: 0,
  };

  const players = playersSnap.docs.map((d) => {
    const p = d.data() as PlayerAdminDoc;
    const loc = locById.get(p.playerId) ?? null;
    const cls = classifyPlayerLiveness({
      loc,
      player: p,
      settings,
      phase: gs.phase,
      serverNow: nowMs,
    });

    if (p.status === 'ALIVE') {
      if (cls.displayStatus === 'ONLINE_ACTIVE') counts.active++;
      else if (cls.displayStatus === 'GPS_OFF_COUNTDOWN') counts.gpsOff++;
      else if (cls.displayStatus === 'OFFLINE_COUNTDOWN') counts.offline++;
      else if (cls.displayStatus === 'APP_CLOSED_COUNTDOWN') counts.appClosed++;
      else if (cls.displayStatus === 'LIVENESS_EXEMPT') counts.exempt++;
      if (p.pendingLivenessReview) counts.pendingReview++;
    } else if (cls.displayStatus === 'ELIMINATED_TIMEOUT') {
      counts.timedOut++;
    }

    return {
      playerId: p.playerId,
      badgeNumber: p.badgeNumber,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      displayName: p.displayName,
      status: p.status,
      livenessStatus: cls.displayStatus,
      activeCountdownType: cls.activeCountdownType,
      expiresAtMs: cls.expiresAtMs,
      livenessRemainingSeconds: cls.remainingSeconds,
      secondsSinceSeen: cls.secondsSinceSeen,
      gpsHealth: loc?.gpsHealth ?? 'OK',
      lastClientEvent: loc?.lastClientEvent ?? null,
      livenessExemptUntilMs:
        p.livenessExemptUntilMs && p.livenessExemptUntilMs > nowMs
          ? p.livenessExemptUntilMs
          : null,
      livenessExemptReason: p.livenessExemptReason ?? null,
      pendingLivenessReview: Boolean(p.pendingLivenessReview),
      pendingLivenessReason: p.pendingLivenessReason ?? null,
      eliminationMethod: p.eliminationMethod ?? null,
    };
  });

  return NextResponse.json({
    ok: true,
    phase: gs.phase,
    counts,
    players,
    serverNowMs: nowMs,
  });
}
