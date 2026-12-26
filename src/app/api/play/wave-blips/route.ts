import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { getLocationStore } from '@/lib/location-store';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import { getCachedGameState } from '@/lib/server-game';
import type { WaveDoc } from '@/types/game';

const NO_STORE = { 'Cache-Control': 'no-store, private' };

/**
 * Anonymous Free-For-All Blackout Wave Blip Radar.
 * Returns ONLY `{ ephemId, lat, lng, accuracyMeters }` while an active wave runs
 * (`serverNow >= wave.startsAtMs && serverNow <= wave.endsAtMs`).
 * ZERO player names, ZERO BLK-XXX bib numbers, ZERO player IDs!
 */
export async function GET(req: NextRequest) {
  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const nowMs = Date.now();
  const [settings, gs] = await Promise.all([
    getOrInitGpsSettings(),
    getCachedGameState(),
  ]);

  if (settings.ffaWaveRadarMode === 'OFF' || auth.player.status !== 'ALIVE' || auth.player.isRestricted) {
    return NextResponse.json({ ok: true, mode: 'HIDDEN_DARK', blips: [], serverNowMs: nowMs }, { headers: NO_STORE });
  }

  let waveLive = false;
  let waveEndsAtMs: number | null = null;
  if (gs.activeWave?.status === 'ACTIVE' && gs.activeWave.waveId) {
    const wSnap = await getAdminDb().collection('waves').doc(gs.activeWave.waveId).get();
    if (wSnap.exists) {
      const w = wSnap.data() as WaveDoc;
      if (w.status === 'ACTIVE' && nowMs >= w.startedAtMs && nowMs <= w.endsAtMs) {
        waveLive = true;
        waveEndsAtMs = w.endsAtMs;
      }
    }
  }

  if (!waveLive) {
    return NextResponse.json({ ok: true, mode: 'HIDDEN_DARK', blips: [], serverNowMs: nowMs }, { headers: NO_STORE });
  }

  const [aliveSnap, locs] = await Promise.all([
    getAdminDb().collection('players_admin').where('status', '==', 'ALIVE').select('playerId').get(),
    getLocationStore().getAllLiveLocations(),
  ]);
  const aliveIds = new Set(aliveSnap.docs.map((d) => d.id));
  const maxAgeMs = settings.maxSnapshotAgeSeconds * 1000;

  const blips = locs
    .filter(
      (l) =>
        aliveIds.has(l.playerId) &&
        l.playerId !== auth.player.playerId &&
        nowMs - l.serverUpdatedAtMs <= maxAgeMs
    )
    .map((l) => ({
      ephemId: crypto
        .createHash('sha256')
        .update(`${gs.activeWave!.waveId}:${l.playerId}`)
        .digest('hex')
        .slice(0, 10),
      lat: l.lat,
      lng: l.lng,
      accuracyMeters: l.accuracyMeters,
    }));

  return NextResponse.json(
    { ok: true, mode: 'ANONYMOUS_BLIPS', waveEndsAtMs, blips, serverNowMs: nowMs },
    { headers: NO_STORE }
  );
}
