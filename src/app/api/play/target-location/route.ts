import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { formatPublicCode } from '@/lib/game-engine';
import { deterministicFuzzPoint } from '@/lib/geofence';
import { getLocationStore } from '@/lib/location-store';
import { getOrInitGpsSettings, resolveTargetLocationMode } from '@/lib/gps-service';
import { getCachedGameState, getSectorMap } from '@/lib/server-game';
import type { PlayerAdminDoc, WaveDoc } from '@/types/game';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store, private' };

/**
 * Strictly returns ONLY the authenticated hunter's currently assigned target position.
 * INVARIANTS:
 *  - Under `WAVE_ONLY_LIVE` (default): returns `HIDDEN_DARK` with ZERO coordinates
 *    whenever no wave is active OR 1ms past authoritative `wave.endsAtMs`.
 *  - Returns `HIDDEN_RESTRICTED` if caller is restricted or not ALIVE.
 *  - Returns `isOnHold: true` (no GPS coords) if target is restricted.
 *  - NEVER returns `hunterId` or any third player's data.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const player = auth.player;
  const nowMs = Date.now();

  const [settings, gs] = await Promise.all([
    getOrInitGpsSettings(),
    getCachedGameState(),
  ]);

  // Verify authoritative wave doc when game_state claims a wave is active
  let authoritativeWave: {
    status: 'ACTIVE' | 'CLOSED';
    startedAtMs?: number;
    endsAtMs: number;
    waveNumber: number;
  } | null = null;
  if (gs.activeWave?.status === 'ACTIVE' && gs.activeWave.waveId) {
    const wSnap = await getAdminDb().collection('waves').doc(gs.activeWave.waveId).get();
    if (wSnap.exists) {
      const w = wSnap.data() as WaveDoc;
      authoritativeWave = {
        status: w.status,
        startedAtMs: w.startedAtMs,
        endsAtMs: w.endsAtMs,
        waveNumber: w.waveNumber,
      };
    }
  }

  const vis = resolveTargetLocationMode({
    callerStatus: player.status,
    callerRestricted: Boolean(player.isRestricted),
    hunterVisibilityMode: settings.hunterVisibilityMode,
    activeWave: authoritativeWave,
    waveEndLastPinGraceSeconds: settings.waveEndLastPinGraceSeconds ?? 0,
    nowMs,
  });

  if (vis.mode === 'HIDDEN_RESTRICTED') {
    return NextResponse.json(
      { ok: true, mode: 'HIDDEN_RESTRICTED', waveActive: false, serverNowMs: nowMs },
      { headers: NO_STORE_HEADERS }
    );
  }

  if (vis.mode === 'HIDDEN_DARK') {
    // Hard cutoff: explicitly ZERO lat, lng, accuracyMeters, or prior coordinates!
    return NextResponse.json(
      {
        ok: true,
        mode: 'HIDDEN_DARK',
        waveActive: false,
        nextWaveScheduledAtMs: gs.nextWaveScheduledAtMs ?? null,
        serverNowMs: nowMs,
      },
      { headers: NO_STORE_HEADERS }
    );
  }

  if (!player.targetId) {
    return NextResponse.json(
      { ok: true, mode: 'NO_TARGET', waveActive: vis.waveActive, serverNowMs: nowMs },
      { headers: NO_STORE_HEADERS }
    );
  }

  const [targetSnap, targetLoc, sectorMap] = await Promise.all([
    getAdminDb().collection('players_admin').doc(player.targetId).get(),
    getLocationStore().getPlayerLocation(player.targetId),
    getSectorMap(),
  ]);

  if (!targetSnap.exists) {
    return NextResponse.json(
      { ok: true, mode: 'NO_TARGET', waveActive: vis.waveActive, serverNowMs: nowMs },
      { headers: NO_STORE_HEADERS }
    );
  }

  const target = targetSnap.data() as PlayerAdminDoc;
  if (target.status !== 'ALIVE') {
    return NextResponse.json(
      { ok: true, mode: 'NO_TARGET', waveActive: vis.waveActive, serverNowMs: nowMs },
      { headers: NO_STORE_HEADERS }
    );
  }

  const publicCode = target.publicCode || formatPublicCode(target.badgeNumber);

  // Target restricted in a Red Zone → generic non-punitive hold (no coords leaked)
  if (target.isRestricted) {
    return NextResponse.json(
      {
        ok: true,
        mode: vis.mode,
        waveActive: vis.waveActive,
        waveNumber: vis.waveNumber,
        waveEndsAtMs: vis.waveEndsAtMs,
        refreshAfterSeconds: settings.waveRadarRefreshSeconds ?? 10,
        target: {
          displayName: target.displayName,
          publicCode,
          isOnHold: true,
        },
        serverNowMs: nowMs,
      },
      { headers: NO_STORE_HEADERS }
    );
  }

  if (vis.mode === 'SECTOR_PING_ONLY') {
    const sectorName = target.lastSectorId
      ? sectorMap.get(target.lastSectorId)?.name ?? null
      : null;
    return NextResponse.json(
      {
        ok: true,
        mode: 'SECTOR_PING_ONLY',
        waveActive: vis.waveActive,
        target: {
          displayName: target.displayName,
          publicCode,
          isOnHold: false,
          sectorName: target.isPingExposed ? sectorName : null,
        },
        serverNowMs: nowMs,
      },
      { headers: NO_STORE_HEADERS }
    );
  }

  if (!targetLoc) {
    return NextResponse.json(
      {
        ok: true,
        mode: 'STALE',
        waveActive: vis.waveActive,
        waveNumber: vis.waveNumber,
        waveEndsAtMs: vis.waveEndsAtMs,
        refreshAfterSeconds: settings.waveRadarRefreshSeconds ?? 10,
        target: {
          displayName: target.displayName,
          publicCode,
          isOnHold: false,
        },
        serverNowMs: nowMs,
      },
      { headers: NO_STORE_HEADERS }
    );
  }

  const windowBucket = Math.floor(nowMs / 60_000);
  const fuzzed = deterministicFuzzPoint({
    lat: targetLoc.lat,
    lng: targetLoc.lng,
    playerId: target.playerId,
    windowBucket,
    fuzzMeters: settings.targetFuzzMeters,
  });

  const isStale = nowMs - targetLoc.serverUpdatedAtMs > settings.maxSnapshotAgeSeconds * 1000;

  return NextResponse.json(
    {
      ok: true,
      mode: isStale ? 'STALE' : vis.mode,
      waveActive: vis.waveActive,
      waveNumber: vis.waveNumber,
      waveEndsAtMs: vis.waveEndsAtMs,
      refreshAfterSeconds: settings.waveRadarRefreshSeconds ?? 10,
      target: {
        displayName: target.displayName,
        publicCode,
        isOnHold: false,
        lat: fuzzed.lat,
        lng: fuzzed.lng,
        accuracyMeters: targetLoc.accuracyMeters,
        fuzzRadiusMeters: settings.targetFuzzMeters,
        updatedAtMs: targetLoc.serverUpdatedAtMs,
      },
      serverNowMs: nowMs,
    },
    { headers: NO_STORE_HEADERS }
  );
}
