import type {
  EncodedTrailPoint,
  GeoBbox,
  GeoZoneDoc,
  ReplayChunkDoc,
  ReplayFullPayload,
  ReplayMetaDoc,
  ReplayPrivacyMode,
  ReplayTrack,
  TrackingPreset,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // REPLAY TRAIL ENCODER, DECIMATOR, CHUNKER & SANITIZER
// Zero Node.js imports — safe in both API routes and Client Components.
// ==============================================================================

export const TRAIL_FLAG_WAVE_ACTIVE = 1 << 0; // 1
export const TRAIL_FLAG_RESTRICTED = 1 << 1; // 2
export const TRAIL_FLAG_SAFE_ZONE_EXEMPT = 1 << 2; // 4
export const TRAIL_FLAG_TAG_SCORED = 1 << 3; // 8
export const TRAIL_FLAG_ELIMINATED_HERE = 1 << 4; // 16
export const TRAIL_FLAG_WAVE_ANCHOR = 1 << 5; // 32

export const CRITICAL_EVENT_FLAGS =
  TRAIL_FLAG_TAG_SCORED | TRAIL_FLAG_ELIMINATED_HERE | TRAIL_FLAG_WAVE_ANCHOR;

export const MAX_TRAIL_POINTS_PER_PLAYER = 400;
export const DECIMATE_TARGET_POINTS = 360;
export const MAX_CHUNK_BYTES = 480_000; // Strictly < 500 KB serialized JSON

export function encodePoint(
  offsetSec: number,
  lat: number,
  lng: number,
  flags = 0
): EncodedTrailPoint {
  return [
    Math.max(0, Math.round(offsetSec)),
    Math.round(lat * 1e5),
    Math.round(lng * 1e5),
    flags | 0,
  ];
}

export function decodePoint(pt: EncodedTrailPoint): {
  offsetSec: number;
  lat: number;
  lng: number;
  flags: number;
} {
  return {
    offsetSec: pt[0],
    lat: pt[1] / 1e5,
    lng: pt[2] / 1e5,
    flags: pt[3],
  };
}

export function shouldAppendTrailSample(input: {
  preset: TrackingPreset;
  isFinale1v1: boolean;
  lastSampleAtMs: number | null;
  nowMs: number;
  movedMeters: number;
  isCriticalEvent: boolean;
}): boolean {
  if (input.isCriticalEvent) return true;
  if (input.lastSampleAtMs === null) return true;
  const dtSec = (input.nowMs - input.lastSampleAtMs) / 1000;
  const intervalSec = input.isFinale1v1
    ? 15
    : input.preset === 'BALANCED_20S'
      ? 40
      : 60;
  if (dtSec >= intervalSec) return true;
  if (input.movedMeters >= 25 && dtSec >= 15) return true;
  return false;
}

/**
 * Decimates a trail to `<= maxPoints` while strictly preserving:
 *  - first point
 *  - last point
 *  - EVERY point carrying critical event flags (TAG_SCORED, ELIMINATED_HERE, WAVE_ANCHOR)
 */
export function decimateTrailPreserveEvents(
  points: EncodedTrailPoint[],
  maxPoints = DECIMATE_TARGET_POINTS
): EncodedTrailPoint[] {
  if (points.length <= maxPoints) return points;

  const kept: EncodedTrailPoint[] = [];
  let routineCounter = 0;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const isEdge = i === 0 || i === points.length - 1;
    const isCritical = (pt[3] & CRITICAL_EVENT_FLAGS) !== 0;

    if (isEdge || isCritical) {
      kept.push(pt);
    } else {
      routineCounter++;
      if (routineCounter % 2 === 1) {
        kept.push(pt);
      }
    }
  }

  // Recurse if still above maxPoints (rare: extremely long event)
  if (kept.length > maxPoints && kept.length < points.length) {
    return decimateTrailPreserveEvents(kept, maxPoints);
  }
  return kept;
}

export function appendAndCapTrail(
  existing: EncodedTrailPoint[] | undefined,
  nextPoint: EncodedTrailPoint,
  hardCap = MAX_TRAIL_POINTS_PER_PLAYER
): EncodedTrailPoint[] {
  const arr = existing ? [...existing, nextPoint] : [nextPoint];
  if (arr.length > hardCap) {
    return decimateTrailPreserveEvents(arr, DECIMATE_TARGET_POINTS);
  }
  return arr;
}

/**
 * Splits tracks into chunk docs guaranteed strictly `< maxChunkBytes` serialized JSON.
 */
export function chunkReplayTracks(
  tracks: ReplayTrack[],
  maxChunkBytes = MAX_CHUNK_BYTES
): ReplayChunkDoc[] {
  const chunks: ReplayChunkDoc[] = [];
  let current: ReplayTrack[] = [];
  let currentBytes = 32; // envelope overhead

  for (const track of tracks) {
    const trackBytes = JSON.stringify(track).length + 2;
    if (current.length > 0 && currentBytes + trackBytes > maxChunkBytes) {
      chunks.push({ chunkIndex: chunks.length, tracks: current });
      current = [];
      currentBytes = 32;
    }
    current.push(track);
    currentBytes += trackBytes;
  }

  if (current.length > 0) {
    chunks.push({ chunkIndex: chunks.length, tracks: current });
  }
  return chunks;
}

/**
 * Computes padded bounding box from active zones + valid trail points.
 */
export function computeReplayBounds(
  zones: Pick<GeoZoneDoc, 'polygon' | 'active'>[],
  tracks: ReplayTrack[],
  fallbackCenter: { lat: number; lng: number }
): GeoBbox {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const z of zones) {
    if (!z.active) continue;
    for (const p of z.polygon) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
  }
  for (const t of tracks) {
    for (const pt of t.points) {
      const lat = pt[1] / 1e5;
      const lng = pt[2] / 1e5;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
  }

  if (!Number.isFinite(minLat) || !Number.isFinite(maxLat)) {
    return {
      minLat: fallbackCenter.lat - 0.0015,
      maxLat: fallbackCenter.lat + 0.0015,
      minLng: fallbackCenter.lng - 0.0018,
      maxLng: fallbackCenter.lng + 0.0018,
    };
  }

  const latPad = Math.max(0.0003, (maxLat - minLat) * 0.12);
  const lngPad = Math.max(0.0003, (maxLng - minLng) * 0.12);
  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLng: minLng - lngPad,
    maxLng: maxLng + lngPad,
  };
}

/**
 * Sanitizes compiled replay metadata strictly according to `replayPrivacyMode`.
 * NEVER leaks uid, playerId, qrToken, backupCode, claimCode, hunterId, or rollOrRegNo.
 */
export function sanitizeReplayForPrivacy(
  payload: ReplayFullPayload,
  mode: ReplayPrivacyMode
): ReplayFullPayload {
  const playersSummary = payload.meta.playersSummary.map((p) => {
    if (mode === 'ANONYMOUS') {
      return {
        ephemId: p.ephemId,
        finalStatus: p.finalStatus,
        tagsCount: p.tagsCount,
        eliminatedAtSec: p.eliminatedAtSec,
        distanceKm: p.distanceKm,
      };
    }
    if (mode === 'CALLSIGN_ONLY') {
      return {
        ephemId: p.ephemId,
        publicCode: p.publicCode,
        branch: p.branch,
        year: p.year,
        finalStatus: p.finalStatus,
        tagsCount: p.tagsCount,
        eliminatedAtSec: p.eliminatedAtSec,
        distanceKm: p.distanceKm,
        earnedBadge: p.earnedBadge,
      };
    }
    return { ...p };
  });

  const events = payload.meta.events.map((ev) => {
    if (mode === 'ANONYMOUS') {
      return {
        offsetSec: ev.offsetSec,
        type: ev.type,
        latE5: ev.latE5,
        lngE5: ev.lngE5,
        sectorName: ev.sectorName,
        waveNumber: ev.waveNumber,
      };
    }
    if (mode === 'CALLSIGN_ONLY') {
      return {
        offsetSec: ev.offsetSec,
        type: ev.type,
        latE5: ev.latE5,
        lngE5: ev.lngE5,
        primaryCode: ev.primaryCode,
        secondaryCode: ev.secondaryCode,
        sectorName: ev.sectorName,
        waveNumber: ev.waveNumber,
      };
    }
    return { ...ev };
  });

  const sanitizeWinner = (
    w?: { ephemId: string; publicCode?: string; displayName?: string; tagsCount: number }
  ) => {
    if (!w) return undefined;
    if (mode === 'ANONYMOUS') return { ephemId: w.ephemId, tagsCount: w.tagsCount };
    if (mode === 'CALLSIGN_ONLY') {
      return { ephemId: w.ephemId, publicCode: w.publicCode, tagsCount: w.tagsCount };
    }
    return { ...w };
  };

  const meta: ReplayMetaDoc = {
    ...payload.meta,
    replayPrivacyMode: mode,
    playersSummary,
    events,
    winners: {
      champion: sanitizeWinner(payload.meta.winners.champion),
      topHunter: sanitizeWinner(payload.meta.winners.topHunter),
    },
  };

  return { meta, tracks: payload.tracks };
}
