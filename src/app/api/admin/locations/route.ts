import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { formatPublicCode } from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import {
  estimateFestDayGpsWrites,
  getAllGeoZones,
  getOrInitGpsSettings,
} from '@/lib/gps-service';
import { sweepExpiredYellowZones } from '@/lib/yellow-zone-service';
import { getOrInitGameState } from '@/lib/server-game';
import type { PlayerAdminDoc, PlayerLocationDoc } from '@/types/game';

let lastYellowSweepAtMs = 0;

/**
 * Full operational radar view for Coordinators (`/admin` → Live Radar).
 * Includes optional `targetId` for "ADMIN EYES ONLY: Show Hunt Lines" toggle.
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const nowMs = Date.now();
  const settings = await getOrInitGpsSettings();
  // Throttled anti-Airplane-Mode sweep (max once per 5s while Live Radar is open)
  if (nowMs - lastYellowSweepAtMs >= 5_000) {
    lastYellowSweepAtMs = nowMs;
    await sweepExpiredYellowZones({ settings, nowMs }).catch(() => undefined);
  }

  const [gs, playersSnap, locations, zones, alertsSnap] = await Promise.all([
    getOrInitGameState(),
    getAdminDb().collection('players_admin').get(),
    getLocationStore().getAllLiveLocations(),
    getAllGeoZones(),
    getAdminDb().collection('anomaly_alerts').where('status', '==', 'OPEN').get(),
  ]);

  const locById = new Map<string, PlayerLocationDoc>();
  for (const l of locations) locById.set(l.playerId, l);

  const openAlertPlayerIds = new Set<string>();
  for (const d of alertsSnap.docs) {
    const pids = (d.data().playerIds ?? []) as string[];
    for (const id of pids) openAlertPlayerIds.add(id);
  }

  const maxAgeMs = settings.maxSnapshotAgeSeconds * 1000;

  const items = playersSnap.docs.map((d) => {
    const p = d.data() as PlayerAdminDoc;
    const loc = locById.get(p.playerId) ?? null;
    const ageMs = loc ? Math.max(0, nowMs - loc.serverUpdatedAtMs) : null;
    const isStale = loc ? ageMs! > maxAgeMs : true;

    return {
      playerId: p.playerId,
      badgeNumber: p.badgeNumber,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      displayName: p.displayName,
      branch: p.branch,
      year: p.year,
      status: p.status,
      isRestricted: Boolean(p.isRestricted),
      restriction: p.restriction ?? null,
      restrictionCount: p.restrictionCount ?? 0,
      yellowZoneState: p.yellowZoneState?.active ? p.yellowZoneState : null,
      safeZoneExemptUntilMs:
        p.safeZoneExemptUntilMs && p.safeZoneExemptUntilMs > nowMs
          ? p.safeZoneExemptUntilMs
          : null,
      safeZoneExemptReason: p.safeZoneExemptReason ?? null,
      eliminationMethod: p.eliminationMethod ?? null,
      targetId: p.targetId,
      tagsCount: p.tagsCount,
      badgeStrikes: p.badgeStrikes ?? 0,
      gpsPermissionState: p.gpsPermissionState ?? 'UNKNOWN',
      hasOpenAlert: openAlertPlayerIds.has(p.playerId),
      isDemo: Boolean(p.isDemo),
      location: loc
        ? {
            lat: loc.lat,
            lng: loc.lng,
            accuracyMeters: loc.accuracyMeters,
            serverUpdatedAtMs: loc.serverUpdatedAtMs,
            ageSeconds: Math.round((ageMs ?? 0) / 1000),
            isStale,
            gpsStatus: isStale ? 'STALE' : loc.gpsStatus,
            lastSpeedMps: loc.lastSpeedMps,
            lastDistanceJumpMeters: loc.lastDistanceJumpMeters,
            insideZoneIds: loc.insideZoneIds,
            insideSafeZoneIds: loc.insideSafeZoneIds,
            consecutiveRedZoneHits: loc.consecutiveRedZoneHits,
          }
        : null,
    };
  });

  const aliveCount = items.filter((i) => i.status === 'ALIVE').length;
  const yellowActiveCount = items.filter((i) => Boolean(i.yellowZoneState?.active)).length;
  const quotaEstimate = estimateFestDayGpsWrites({
    playerCount: Math.max(aliveCount, 100),
    hours: 4,
    preset: settings.trackingPreset,
  });

  return NextResponse.json({
    ok: true,
    settings,
    phase: gs.phase,
    activeReveal: gs.activeReveal ?? null,
    zones,
    players: items,
    yellowActiveCount,
    quotaEstimate,
    serverNowMs: nowMs,
  });
}
