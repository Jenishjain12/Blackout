import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { formatPublicCode } from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import { getAllGeoZones, getOrInitGpsSettings } from '@/lib/gps-service';
import type { PlayerAdminDoc, PlayerLocationDoc } from '@/types/game';

/**
 * Lists RESTRICTED players + pending appeals + last GPS fix for Marshals.
 * Only exposes all active players' GPS coordinates if Admin enables `marshalCanViewAllGps`.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const [settings, playersSnap, locations, zones] = await Promise.all([
    getOrInitGpsSettings(),
    getAdminDb().collection('players_admin').get(),
    getLocationStore().getAllLiveLocations(),
    getAllGeoZones(),
  ]);

  const locById = new Map<string, PlayerLocationDoc>();
  for (const l of locations) locById.set(l.playerId, l);

  const players = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const restricted = players
    .filter((p) => p.isRestricted && p.status === 'ALIVE')
    .map((p) => {
      const loc = locById.get(p.playerId) ?? null;
      return {
        playerId: p.playerId,
        badgeNumber: p.badgeNumber,
        publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
        displayName: p.displayName,
        branch: p.branch,
        year: p.year,
        restrictionCount: p.restrictionCount ?? 1,
        restriction: p.restriction ?? null,
        lastLocation: loc
          ? {
              lat: loc.lat,
              lng: loc.lng,
              accuracyMeters: loc.accuracyMeters,
              serverUpdatedAtMs: loc.serverUpdatedAtMs,
              gpsStatus: loc.gpsStatus,
            }
          : null,
      };
    });

  const allLiveGps = settings.marshalCanViewAllGps
    ? players
        .filter((p) => p.status === 'ALIVE')
        .map((p) => {
          const loc = locById.get(p.playerId);
          if (!loc) return null;
          return {
            playerId: p.playerId,
            publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
            displayName: p.displayName,
            isRestricted: Boolean(p.isRestricted),
            lat: loc.lat,
            lng: loc.lng,
            accuracyMeters: loc.accuracyMeters,
            serverUpdatedAtMs: loc.serverUpdatedAtMs,
          };
        })
        .filter(Boolean)
    : [];

  return NextResponse.json({
    ok: true,
    restricted,
    marshalCanViewAllGps: settings.marshalCanViewAllGps,
    allLiveGps,
    zones: zones.filter((z) => z.active),
    campusCenter: settings.campusCenter,
  });
}
