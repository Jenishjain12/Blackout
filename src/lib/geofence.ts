import crypto from 'node:crypto';
import type { GeoBbox, GeoPoint, GeoZoneDoc, SafeZonePolicy } from '@/types/game';
import { GPS_SAFE_HYSTERESIS_METERS } from '@/lib/constants';
export {
  buildOuterBufferPolygon,
  buildInnerWarningStripRing,
  polygonCentroid,
} from '@/lib/geo-math';

// ==============================================================================
// BLACKOUT // PURE GEOSPATIAL, GEOFENCE & ANTI-SPOOF ENGINE
// Zero external dependencies; sub-meter local equirectangular accuracy across
// a college campus. Fully unit-testable in Node/Vitest.
// ==============================================================================

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function isValidCoordinate(point: GeoPoint): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return false;
  if (point.lat < -90 || point.lat > 90) return false;
  if (point.lng < -180 || point.lng > 180) return false;
  // Reject "null island" (0, 0) glitches
  if (Math.abs(point.lat) < 0.0001 && Math.abs(point.lng) < 0.0001) return false;
  return true;
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function bearingDegrees(from: GeoPoint, to: GeoPoint): number {
  const lat1 = from.lat * DEG_TO_RAD;
  const lat2 = to.lat * DEG_TO_RAD;
  const dLng = (to.lng - from.lng) * DEG_TO_RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function cardinalDirection(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const normalized = ((deg % 360) + 360) % 360;
  return dirs[Math.round(normalized / 45) % 8];
}

export function computeBbox(polygon: GeoPoint[]): GeoBbox {
  if (polygon.length === 0) {
    return { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 };
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of polygon) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  return { minLat, maxLat, minLng, maxLng };
}

export function isPointInBbox(point: GeoPoint, bbox: GeoBbox): boolean {
  return (
    point.lat >= bbox.minLat &&
    point.lat <= bbox.maxLat &&
    point.lng >= bbox.minLng &&
    point.lng <= bbox.maxLng
  );
}

/**
 * Equirectangular projection to local meter plane centered at `origin`.
 */
function toLocalMeters(p: GeoPoint, origin: GeoPoint): { x: number; y: number } {
  const cosLat = Math.cos(origin.lat * DEG_TO_RAD);
  return {
    x: (p.lng - origin.lng) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat,
    y: (p.lat - origin.lat) * DEG_TO_RAD * EARTH_RADIUS_M,
  };
}

function fromLocalMeters(xy: { x: number; y: number }, origin: GeoPoint): GeoPoint {
  const cosLat = Math.cos(origin.lat * DEG_TO_RAD) || 1;
  return {
    lat: origin.lat + (xy.y / EARTH_RADIUS_M) * RAD_TO_DEG,
    lng: origin.lng + (xy.x / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG,
  };
}

function distancePointToSegment(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): { distance: number; closest: { x: number; y: number } } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const dist = Math.hypot(p.x - a.x, p.y - a.y);
    return { distance: dist, closest: a };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return { distance: Math.hypot(p.x - closest.x, p.y - closest.y), closest };
}

/**
 * Robust ray-casting point-in-polygon check (handles concave polygons & boundary points).
 * Treats points strictly on an edge or vertex (within 0.1m) as inside.
 */
export function isPointInPolygon(point: GeoPoint, polygon: GeoPoint[]): boolean {
  if (polygon.length < 3) return false;

  // Check if directly on any edge/vertex within 0.1m
  const pLocal = { x: 0, y: 0 };
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = toLocalMeters(polygon[j], point);
    const b = toLocalMeters(polygon[i], point);
    if (distancePointToSegment(pLocal, a, b).distance <= 0.1) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng;
    const yi = polygon[i].lat;
    const xj = polygon[j].lng;
    const yj = polygon[j].lat;

    const intersect =
      yi > point.lat !== yj > point.lat &&
      point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function minDistanceToPolygonEdgeMeters(point: GeoPoint, polygon: GeoPoint[]): {
  distanceMeters: number;
  closestPoint: GeoPoint;
} {
  if (polygon.length === 0) {
    return { distanceMeters: Infinity, closestPoint: point };
  }
  if (polygon.length === 1) {
    return { distanceMeters: haversineMeters(point, polygon[0]), closestPoint: polygon[0] };
  }
  const pLocal = { x: 0, y: 0 };
  let bestDist = Infinity;
  let bestClosest = { x: 0, y: 0 };
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = toLocalMeters(polygon[j], point);
    const b = toLocalMeters(polygon[i], point);
    const seg = distancePointToSegment(pLocal, a, b);
    if (seg.distance < bestDist) {
      bestDist = seg.distance;
      bestClosest = seg.closest;
    }
  }
  return {
    distanceMeters: bestDist,
    closestPoint: fromLocalMeters(bestClosest, point),
  };
}

/**
 * Computes bearing & distance for `"Walk ~38m NE to exit Red Zone"`.
 */
export function nearestExitPointFromRedZone(
  point: GeoPoint,
  targetPolygon: GeoPoint[]
): { bearingDeg: number; distanceMeters: number; cardinal: string; exitPoint: GeoPoint } {
  const { distanceMeters, closestPoint } = minDistanceToPolygonEdgeMeters(point, targetPolygon);
  // Add small margin so user clears the edge cleanly
  const paddedDistance = Math.max(1, Math.round(distanceMeters + 5));
  const deg = Math.round(bearingDegrees(point, closestPoint));
  return {
    bearingDeg: deg,
    distanceMeters: paddedDistance,
    cardinal: cardinalDirection(deg),
    exitPoint: closestPoint,
  };
}

export interface ZoneEvaluationResult {
  accuracyAccepted: boolean;
  gpsStatus: 'OK' | 'LOW_ACCURACY';
  violatedZones: Array<{
    zoneId: string;
    zoneName: string;
    reason: 'RED_ZONE' | 'OUTSIDE_PLAY_BOUNDARY' | 'LOCKED_SECTOR';
    enforcementOverride: GeoZoneDoc['enforcementOverride'];
    nearestExit: { bearingDeg: number; distanceMeters: number; cardinal: string };
  }>;
  insideSafeZoneIds: string[];
  /** True only when strictly outside every active red zone & inside play boundary with >= hysteresis margin */
  safelyClearForAutoRelease: boolean;
}

/**
 * Evaluates a player's fix against all active RED_ZONEs, PLAY_BOUNDARY,
 * linked LOCKED sectors, and informational SAFE_ZONEs.
 */
export function evaluatePlayerZones(input: {
  point: GeoPoint;
  accuracyMeters: number;
  zones: GeoZoneDoc[];
  lockedSectorIds: ReadonlySet<string>;
  maxAllowedAccuracyMeters: number;
  redZoneEdgeBufferMeters: number;
  safeHysteresisMeters?: number;
}): ZoneEvaluationResult {
  const {
    point,
    accuracyMeters,
    zones,
    lockedSectorIds,
    maxAllowedAccuracyMeters,
    redZoneEdgeBufferMeters,
    safeHysteresisMeters = GPS_SAFE_HYSTERESIS_METERS,
  } = input;

  if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0 || accuracyMeters > maxAllowedAccuracyMeters) {
    return {
      accuracyAccepted: false,
      gpsStatus: 'LOW_ACCURACY',
      violatedZones: [],
      insideSafeZoneIds: [],
      safelyClearForAutoRelease: false,
    };
  }

  const violatedZones: ZoneEvaluationResult['violatedZones'] = [];
  const insideSafeZoneIds: string[] = [];
  let minSafeClearanceMeters = Infinity;

  for (const zone of zones) {
    if (!zone.polygon || zone.polygon.length < 3) continue;

    // Determine effective role: linked LOCKED sector automatically becomes an active RED_ZONE
    const isLinkedLockedSector = Boolean(
      zone.linkedSectorId && lockedSectorIds.has(zone.linkedSectorId)
    );
    const effectiveIsRed =
      (zone.active && zone.type === 'RED_ZONE') || isLinkedLockedSector;

    if (effectiveIsRed) {
      const bbox = zone.bbox ?? computeBbox(zone.polygon);
      const inside = isPointInBbox(point, bbox) && isPointInPolygon(point, zone.polygon);
      const edge = minDistanceToPolygonEdgeMeters(point, zone.polygon);

      if (inside) {
        if (edge.distanceMeters >= redZoneEdgeBufferMeters) {
          const exit = nearestExitPointFromRedZone(point, zone.polygon);
          violatedZones.push({
            zoneId: zone.id,
            zoneName: zone.name,
            reason: isLinkedLockedSector && zone.type !== 'RED_ZONE' ? 'LOCKED_SECTOR' : 'RED_ZONE',
            enforcementOverride: zone.enforcementOverride ?? 'DEFAULT',
            nearestExit: {
              bearingDeg: exit.bearingDeg,
              distanceMeters: exit.distanceMeters,
              cardinal: exit.cardinal,
            },
          });
        }
        minSafeClearanceMeters = 0;
      } else {
        minSafeClearanceMeters = Math.min(minSafeClearanceMeters, edge.distanceMeters);
      }
      continue;
    }

    if (!zone.active) continue;

    if (zone.type === 'PLAY_BOUNDARY') {
      const bbox = zone.bbox ?? computeBbox(zone.polygon);
      const inside = isPointInBbox(point, bbox) && isPointInPolygon(point, zone.polygon);
      const edge = minDistanceToPolygonEdgeMeters(point, zone.polygon);

      if (!inside) {
        if (edge.distanceMeters >= redZoneEdgeBufferMeters) {
          const exit = nearestExitPointFromRedZone(point, zone.polygon);
          violatedZones.push({
            zoneId: 'OUTSIDE_PLAY_BOUNDARY',
            zoneName: `Outside ${zone.name}`,
            reason: 'OUTSIDE_PLAY_BOUNDARY',
            enforcementOverride: zone.enforcementOverride ?? 'DEFAULT',
            nearestExit: {
              bearingDeg: exit.bearingDeg,
              distanceMeters: exit.distanceMeters,
              cardinal: exit.cardinal,
            },
          });
        }
        minSafeClearanceMeters = 0;
      } else {
        minSafeClearanceMeters = Math.min(minSafeClearanceMeters, edge.distanceMeters);
      }
      continue;
    }

    if (zone.type === 'SAFE_ZONE') {
      const bbox = zone.bbox ?? computeBbox(zone.polygon);
      if (isPointInBbox(point, bbox) && isPointInPolygon(point, zone.polygon)) {
        insideSafeZoneIds.push(zone.id);
      }
    }
  }

  return {
    accuracyAccepted: true,
    gpsStatus: 'OK',
    violatedZones,
    insideSafeZoneIds,
    safelyClearForAutoRelease:
      violatedZones.length === 0 && minSafeClearanceMeters >= safeHysteresisMeters,
  };
}

/**
 * Flags mock-GPS teleports when two accurate fixes imply impossible speed across >= 40m.
 */
export function evaluateTeleportSpoof(input: {
  prev: { lat: number; lng: number; accuracyMeters: number; serverUpdatedAtMs: number } | null;
  next: { lat: number; lng: number; accuracyMeters: number; serverUpdatedAtMs: number };
  thresholdMps?: number;
}): { suspicious: boolean; impliedSpeedMps: number; distanceMeters: number; reason?: string } {
  const threshold = input.thresholdMps ?? 12;
  const { prev, next } = input;
  if (!prev) {
    return { suspicious: false, impliedSpeedMps: 0, distanceMeters: 0 };
  }
  const dtSec = (next.serverUpdatedAtMs - prev.serverUpdatedAtMs) / 1000;
  const dist = haversineMeters(prev, next);
  if (dtSec < 3 || dist < 40) {
    return { suspicious: false, impliedSpeedMps: dtSec > 0 ? dist / dtSec : 0, distanceMeters: dist };
  }
  const speed = dist / dtSec;
  if (prev.accuracyMeters <= 30 && next.accuracyMeters <= 30 && speed > threshold) {
    return {
      suspicious: true,
      impliedSpeedMps: Math.round(speed * 10) / 10,
      distanceMeters: Math.round(dist),
      reason: `Moved ${Math.round(dist)}m in ${Math.round(dtSec)}s (${(speed * 3.6).toFixed(1)} km/h)`,
    };
  }
  return {
    suspicious: false,
    impliedSpeedMps: Math.round(speed * 10) / 10,
    distanceMeters: Math.round(dist),
  };
}

/**
 * Deterministic per-player-per-window fuzz offset so reloading `/play` repeatedly
 * cannot average out jitter to triangulate the exact position.
 */
export function deterministicFuzzPoint(input: {
  lat: number;
  lng: number;
  playerId: string;
  windowBucket: number;
  fuzzMeters: number;
}): GeoPoint {
  const { lat, lng, playerId, windowBucket, fuzzMeters } = input;
  if (!Number.isFinite(fuzzMeters) || fuzzMeters <= 0) {
    return { lat, lng };
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${playerId}:${windowBucket}:fuzz`)
    .digest();
  const angleRad = (digest.readUInt32BE(0) / 0xffffffff) * 2 * Math.PI;
  const radiusFrac = Math.sqrt(digest.readUInt32BE(4) / 0xffffffff);
  const r = radiusFrac * fuzzMeters;
  const offset = fromLocalMeters(
    { x: Math.cos(angleRad) * r, y: Math.sin(angleRad) * r },
    { lat, lng }
  );
  return offset;
}

export interface SafeZoneEvalHit {
  zoneId: string;
  zoneName: string;
  effectivePolicy: 'ELIMINATE_IMMEDIATELY' | 'LOCK_UNTIL_RELEASE' | 'NON_TAG_ONLY';
  edgeDepthMeters: number;
}

export interface SafeZoneEvaluationResult {
  accuracyAccepted: boolean;
  insideAnySafeZone: boolean;
  lowAccuracyZoneHit: { zoneId: string; zoneName: string } | null;
  enforcedHits: SafeZoneEvalHit[];
}

/**
 * Evaluates active SAFE_ZONE polygons with tighter accuracy gate & inner edge buffer
 * (so players walking right outside a classroom wall aren't falsely eliminated!).
 */
export function evaluateSafeZoneViolations(input: {
  point: GeoPoint;
  accuracyMeters: number;
  zones: GeoZoneDoc[];
  globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY' | 'LOCK_UNTIL_RELEASE' | 'NON_TAG_ONLY';
  safeZoneMaxAccuracyMeters: number;
  safeZoneEdgeBufferMeters: number;
  lockedSectorIds?: ReadonlySet<string>;
}): SafeZoneEvaluationResult {
  const {
    point,
    accuracyMeters,
    zones,
    globalSafeZonePolicy,
    safeZoneMaxAccuracyMeters,
    safeZoneEdgeBufferMeters,
    lockedSectorIds = new Set(),
  } = input;

  const accuracyOk =
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 0 &&
    accuracyMeters <= safeZoneMaxAccuracyMeters;

  const enforcedHits: SafeZoneEvalHit[] = [];
  let insideAnySafeZone = false;
  let lowAccuracyZoneHit: { zoneId: string; zoneName: string } | null = null;

  for (const zone of zones) {
    if (!zone.active || zone.type !== 'SAFE_ZONE') continue;
    // Linked locked sector is evaluated by Red Zone engine, not Safe Zone engine
    if (zone.linkedSectorId && lockedSectorIds.has(zone.linkedSectorId)) continue;
    if (!zone.polygon || zone.polygon.length < 3) continue;

    const bbox = zone.bbox ?? computeBbox(zone.polygon);
    if (!isPointInBbox(point, bbox) || !isPointInPolygon(point, zone.polygon)) continue;

    insideAnySafeZone = true;

    const effectivePolicy: SafeZoneEvalHit['effectivePolicy'] =
      zone.enforcementOverride === 'NON_TAG_ONLY'
        ? 'NON_TAG_ONLY'
        : zone.enforcementOverride === 'LOCK_UNTIL_RELEASE'
          ? 'LOCK_UNTIL_RELEASE'
          : zone.enforcementOverride === 'ELIMINATE_IMMEDIATELY' ||
              zone.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
            ? 'ELIMINATE_IMMEDIATELY'
            : globalSafeZonePolicy;

    if (effectivePolicy === 'NON_TAG_ONLY') continue;

    if (!accuracyOk) {
      if (!lowAccuracyZoneHit) {
        lowAccuracyZoneHit = { zoneId: zone.id, zoneName: zone.name };
      }
      continue;
    }

    const edge = minDistanceToPolygonEdgeMeters(point, zone.polygon);
    if (edge.distanceMeters >= safeZoneEdgeBufferMeters) {
      enforcedHits.push({
        zoneId: zone.id,
        zoneName: zone.name,
        effectivePolicy,
        edgeDepthMeters: Math.round(edge.distanceMeters * 10) / 10,
      });
    }
  }

  return {
    accuracyAccepted: accuracyOk,
    insideAnySafeZone,
    lowAccuracyZoneHit,
    enforcedHits,
  };
}

// ==============================================================================
// CONCENTRIC TWO-TIER ZONE ENGINE (OUTER YELLOW WARNING -> INNER ELIMINATION)
// Exact distance-to-edge math (zero corner miter spikes on concave polygons!).
// ==============================================================================

/**
 * Exact shortest distance in meters from `point` to polygon boundary (0 if inside).
 */
export function distancePointToPolygonMeters(point: GeoPoint, polygon: GeoPoint[]): number {
  if (polygon.length < 3) return Infinity;
  if (isPointInPolygon(point, polygon)) return 0;
  return minDistanceToPolygonEdgeMeters(point, polygon).distanceMeters;
}

/**
 * Computes compass escape direction & distance AWAY from inner restricted cores
 * (never points the player straight through a Red/Safe Zone to escape!).
 */
export function nearestExitDirectionFromZone(input: {
  point: GeoPoint;
  sourceZone: GeoZoneDoc;
  bufferMeters: number;
}): { escapeBearingDeg: number; escapeDistanceMeters: number; escapeCardinal: string } {
  const { point, sourceZone, bufferMeters } = input;
  const edge = minDistanceToPolygonEdgeMeters(point, sourceZone.polygon);

  if (sourceZone.type === 'PLAY_BOUNDARY') {
    // Walk inward from boundary toward polygon centroid
    let sumLat = 0;
    let sumLng = 0;
    for (const p of sourceZone.polygon) {
      sumLat += p.lat;
      sumLng += p.lng;
    }
    const centroid = {
      lat: sumLat / sourceZone.polygon.length,
      lng: sumLng / sourceZone.polygon.length,
    };
    const deg = Math.round(bearingDegrees(point, centroid));
    const need = Math.max(1, Math.round(Math.max(0, bufferMeters - edge.distanceMeters) + 2));
    return {
      escapeBearingDeg: deg,
      escapeDistanceMeters: need,
      escapeCardinal: cardinalDirection(deg),
    };
  }

  if (sourceZone.type === 'YELLOW_ZONE') {
    // Custom standalone yellow zone: head straight out via nearest edge
    const deg = Math.round(bearingDegrees(point, edge.closestPoint));
    return {
      escapeBearingDeg: deg,
      escapeDistanceMeters: Math.max(1, Math.round(edge.distanceMeters + 3)),
      escapeCardinal: cardinalDirection(deg),
    };
  }

  // Outer auto-buffer around RED_ZONE or SAFE_ZONE: move directly AWAY from closest inner edge point
  const awayFromCore = (bearingDegrees(edge.closestPoint, point) + 360) % 360;
  const deg = Math.round(awayFromCore);
  const need = Math.max(1, Math.round(Math.max(0, bufferMeters - edge.distanceMeters) + 3));
  return {
    escapeBearingDeg: deg,
    escapeDistanceMeters: need,
    escapeCardinal: cardinalDirection(deg),
  };
}

export type ConcentricZoneResult =
  | { status: 'LOW_ACCURACY' }
  | {
      status: 'INNER_BREACH';
      zoneType: 'RED_ZONE' | 'SAFE_ZONE' | 'PLAY_BOUNDARY';
      zoneId: string;
      zoneName: string;
      effectiveEnforcement: 'ELIMINATE_AND_BRIDGE' | 'LOCK_UNTIL_RELEASE' | 'ELIMINATE_IMMEDIATELY';
    }
  | {
      status: 'YELLOW_BUFFER';
      sourceZoneId: string;
      sourceZoneName: string;
      sourceZoneType: GeoZoneDoc['type'];
      isCustomYellow: boolean;
      timerSecondsOverride: number | null;
      distanceToInnerMeters: number;
      escapeBearingDeg: number;
      escapeDistanceMeters: number;
      escapeCardinal: string;
    }
  | {
      status: 'CLEAR';
      insideNonTagZone: boolean;
      /** True only when strictly outside every active Yellow buffer by >= hysteresisMeters */
      clearPastYellowHysteresis: boolean;
    };

export function evaluateConcentricZones(input: {
  point: GeoPoint;
  accuracyMeters: number;
  zones: GeoZoneDoc[];
  lockedSectorIds?: ReadonlySet<string>;
  exemptFromSafeZones?: boolean;
  settings: {
    yellowZonesEnabled?: boolean;
    defaultYellowBufferMeters?: number;
    boundaryYellowBufferMeters?: number;
    yellowMaxAccuracyMeters?: number;
    yellowExitHysteresisMeters?: number;
    redZoneEdgeBufferMeters?: number;
    redZoneEnforcementMode?: 'LOCK_UNTIL_RELEASE' | 'ELIMINATE_AND_BRIDGE';
    safeZonePolicy?: SafeZonePolicy;
    safeZoneMaxAccuracyMeters?: number;
    safeZoneEdgeBufferMeters?: number;
  };
}): ConcentricZoneResult {
  const {
    point,
    accuracyMeters,
    zones,
    lockedSectorIds = new Set(),
    exemptFromSafeZones = false,
    settings,
  } = input;

  const yellowMaxAcc = settings.yellowMaxAccuracyMeters ?? 28;
  const redEdgeBuf = settings.redZoneEdgeBufferMeters ?? 0;
  const szMaxAcc = settings.safeZoneMaxAccuracyMeters ?? 25;
  const szEdgeBuf = settings.safeZoneEdgeBufferMeters ?? 3;
  const globalRedMode = settings.redZoneEnforcementMode ?? 'ELIMINATE_AND_BRIDGE';
  const globalSafePolicy = settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY';
  const yellowEnabled = settings.yellowZonesEnabled !== false;
  const defaultBufM = settings.defaultYellowBufferMeters ?? 12;
  const boundaryBufM = settings.boundaryYellowBufferMeters ?? 10;
  const hysteresisM = settings.yellowExitHysteresisMeters ?? 3;

  if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0 || accuracyMeters > yellowMaxAcc) {
    return { status: 'LOW_ACCURACY' };
  }

  let insideNonTagZone = false;
  let yellowHit: Extract<ConcentricZoneResult, { status: 'YELLOW_BUFFER' }> | null = null;
  let minYellowClearance = Infinity;

  // PASS 1: Strict Inner Core Checks (Priority 1 — ALWAYS WINS over Yellow!)
  for (const z of zones) {
    if (!z.polygon || z.polygon.length < 3) continue;
    const isLinkedLocked = Boolean(z.linkedSectorId && lockedSectorIds.has(z.linkedSectorId));
    const effectiveRed = (z.active && z.type === 'RED_ZONE') || isLinkedLocked;

    if (effectiveRed) {
      const inside = isPointInPolygon(point, z.polygon);
      if (inside) {
        const edgeDist = minDistanceToPolygonEdgeMeters(point, z.polygon).distanceMeters;
        if (edgeDist >= redEdgeBuf) {
          const eff: 'ELIMINATE_AND_BRIDGE' | 'LOCK_UNTIL_RELEASE' =
            z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
              ? 'LOCK_UNTIL_RELEASE'
              : z.enforcementOverride === 'ELIMINATE_AND_BRIDGE' ||
                  z.enforcementOverride === 'ELIMINATE_IMMEDIATELY'
                ? 'ELIMINATE_AND_BRIDGE'
                : globalRedMode;
          return {
            status: 'INNER_BREACH',
            zoneType: 'RED_ZONE',
            zoneId: z.id,
            zoneName: z.name,
            effectiveEnforcement: eff,
          };
        }
      }
      continue;
    }

    if (!z.active) continue;

    if (z.type === 'PLAY_BOUNDARY') {
      const inside = isPointInPolygon(point, z.polygon);
      if (!inside) {
        const edgeDist = minDistanceToPolygonEdgeMeters(point, z.polygon).distanceMeters;
        if (edgeDist >= redEdgeBuf) {
          const eff: 'ELIMINATE_AND_BRIDGE' | 'LOCK_UNTIL_RELEASE' =
            z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
              ? 'LOCK_UNTIL_RELEASE'
              : globalRedMode;
          return {
            status: 'INNER_BREACH',
            zoneType: 'PLAY_BOUNDARY',
            zoneId: z.id,
            zoneName: `Outside ${z.name}`,
            effectiveEnforcement: eff,
          };
        }
      }
      continue;
    }

    if (z.type === 'SAFE_ZONE') {
      const inside = isPointInPolygon(point, z.polygon);
      if (!inside) continue;

      const effSafe: SafeZonePolicy =
        z.enforcementOverride === 'NON_TAG_ONLY'
          ? 'NON_TAG_ONLY'
          : z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
            ? 'LOCK_UNTIL_RELEASE'
            : z.enforcementOverride === 'ELIMINATE_IMMEDIATELY' ||
                z.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
              ? 'ELIMINATE_IMMEDIATELY'
              : globalSafePolicy;

      if (effSafe === 'NON_TAG_ONLY') {
        insideNonTagZone = true;
        continue;
      }

      if (exemptFromSafeZones) {
        insideNonTagZone = true;
        continue;
      }

      if (accuracyMeters <= szMaxAcc) {
        const edgeDist = minDistanceToPolygonEdgeMeters(point, z.polygon).distanceMeters;
        if (edgeDist >= szEdgeBuf) {
          return {
            status: 'INNER_BREACH',
            zoneType: 'SAFE_ZONE',
            zoneId: z.id,
            zoneName: z.name,
            effectiveEnforcement:
              effSafe === 'LOCK_UNTIL_RELEASE'
                ? 'LOCK_UNTIL_RELEASE'
                : 'ELIMINATE_IMMEDIATELY',
          };
        }
      }
    }
  }

  // PASS 2: Outer YELLOW_ZONE Buffers (Priority 2)
  if (yellowEnabled) {
    for (const z of zones) {
      if (!z.polygon || z.polygon.length < 3) continue;
      const isLinkedLocked = Boolean(z.linkedSectorId && lockedSectorIds.has(z.linkedSectorId));
      const effectiveRed = (z.active && z.type === 'RED_ZONE') || isLinkedLocked;

      if (!effectiveRed && !z.active) continue;

      // Custom standalone drawn YELLOW_ZONE polygon
      if (z.active && z.type === 'YELLOW_ZONE') {
        const dist = distancePointToPolygonMeters(point, z.polygon);
        if (dist === 0) {
          const exit = nearestExitDirectionFromZone({ point, sourceZone: z, bufferMeters: 0 });
          if (!yellowHit) {
            yellowHit = {
              status: 'YELLOW_BUFFER',
              sourceZoneId: z.id,
              sourceZoneName: z.name,
              sourceZoneType: 'YELLOW_ZONE',
              isCustomYellow: true,
              timerSecondsOverride: z.yellowTimerSeconds ?? null,
              distanceToInnerMeters: 0,
              ...exit,
            };
          }
          minYellowClearance = 0;
        } else {
          minYellowClearance = Math.min(minYellowClearance, dist);
        }
        continue;
      }

      // Skip zones where yellow buffer explicitly disabled
      if (z.yellowBufferEnabled === false) continue;

      // Skip NON_TAG_ONLY or exempted SAFE_ZONEs
      if (z.type === 'SAFE_ZONE' && !effectiveRed) {
        const effSafe: SafeZonePolicy =
          z.enforcementOverride === 'NON_TAG_ONLY'
            ? 'NON_TAG_ONLY'
            : z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
              ? 'LOCK_UNTIL_RELEASE'
              : z.enforcementOverride === 'ELIMINATE_IMMEDIATELY' ||
                  z.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
                ? 'ELIMINATE_IMMEDIATELY'
                : globalSafePolicy;
        if (effSafe === 'NON_TAG_ONLY' || exemptFromSafeZones) continue;
      }

      if (z.type === 'PLAY_BOUNDARY' && z.active) {
        const bufM = z.yellowBufferMeters ?? boundaryBufM;
        if (bufM <= 0) continue;
        const edgeDist = minDistanceToPolygonEdgeMeters(point, z.polygon).distanceMeters;
        if (isPointInPolygon(point, z.polygon)) {
          if (edgeDist <= bufM) {
            const exit = nearestExitDirectionFromZone({ point, sourceZone: z, bufferMeters: bufM });
            if (!yellowHit || edgeDist < yellowHit.distanceToInnerMeters) {
              yellowHit = {
                status: 'YELLOW_BUFFER',
                sourceZoneId: z.id,
                sourceZoneName: `Approaching ${z.name} edge`,
                sourceZoneType: 'PLAY_BOUNDARY',
                isCustomYellow: false,
                timerSecondsOverride: z.yellowTimerSeconds ?? null,
                distanceToInnerMeters: Math.round(edgeDist * 10) / 10,
                ...exit,
              };
            }
            minYellowClearance = 0;
          } else {
            minYellowClearance = Math.min(minYellowClearance, edgeDist - bufM);
          }
        }
        continue;
      }

      if (effectiveRed || (z.active && z.type === 'SAFE_ZONE')) {
        const bufM = z.yellowBufferMeters ?? defaultBufM;
        if (bufM <= 0) continue;
        const dist = distancePointToPolygonMeters(point, z.polygon);
        if (dist > 0 && dist <= bufM) {
          const exit = nearestExitDirectionFromZone({ point, sourceZone: z, bufferMeters: bufM });
          if (!yellowHit || dist < yellowHit.distanceToInnerMeters) {
            yellowHit = {
              status: 'YELLOW_BUFFER',
              sourceZoneId: z.id,
              sourceZoneName: z.name,
              sourceZoneType: effectiveRed ? 'RED_ZONE' : 'SAFE_ZONE',
              isCustomYellow: false,
              timerSecondsOverride: z.yellowTimerSeconds ?? null,
              distanceToInnerMeters: Math.round(dist * 10) / 10,
              ...exit,
            };
          }
          minYellowClearance = 0;
        } else if (dist > bufM) {
          minYellowClearance = Math.min(minYellowClearance, dist - bufM);
        }
      }
    }
  }

  if (yellowHit) return yellowHit;

  return {
    status: 'CLEAR',
    insideNonTagZone,
    clearPastYellowHysteresis: minYellowClearance >= hysteresisM,
  };
}

/**
 * Pure state transition for Yellow Zone timer (handles first entry, overlapping
 * zones preserving earlier expiry, anti-edge-dance quick re-entry resume, and
 * cumulative match bank policy!).
 */
export function computeNextYellowTimer(input: {
  existing: {
    active: boolean;
    startedAtMs: number;
    expiresAtMs: number;
    durationSeconds: number;
  } | null | undefined;
  lastExitedYellowAtMs?: number | null;
  lastYellowRemainingMs?: number | null;
  yellowCumulativeMsUsed?: number;
  baseDurationSeconds: number;
  policy: 'RESUME_ON_QUICK_REENTRY' | 'CUMULATIVE_MATCH_BANK' | 'RESET_EACH_ENTRY';
  reentryCooldownSeconds: number;
  nowMs: number;
}): { startedAtMs: number; expiresAtMs: number; durationSeconds: number; isNewEntry: boolean } {
  const { existing, nowMs, baseDurationSeconds, policy, reentryCooldownSeconds } = input;
  const fullMs = Math.max(10, baseDurationSeconds) * 1000;

  // Already active in a Yellow Zone -> preserve EARLIER expiry (never extend on overlap!)
  if (existing?.active) {
    return {
      startedAtMs: existing.startedAtMs,
      expiresAtMs: existing.expiresAtMs,
      durationSeconds: existing.durationSeconds,
      isNewEntry: false,
    };
  }

  if (policy === 'CUMULATIVE_MATCH_BANK') {
    const used = Math.max(0, input.yellowCumulativeMsUsed ?? 0);
    const rem = Math.max(1000, fullMs - used);
    return {
      startedAtMs: nowMs,
      expiresAtMs: nowMs + rem,
      durationSeconds: Math.round(rem / 1000),
      isNewEntry: true,
    };
  }

  if (
    policy === 'RESUME_ON_QUICK_REENTRY' &&
    typeof input.lastExitedYellowAtMs === 'number' &&
    typeof input.lastYellowRemainingMs === 'number' &&
    input.lastYellowRemainingMs > 0 &&
    nowMs - input.lastExitedYellowAtMs <= reentryCooldownSeconds * 1000
  ) {
    const rem = Math.max(1000, Math.min(fullMs, input.lastYellowRemainingMs));
    return {
      startedAtMs: nowMs,
      expiresAtMs: nowMs + rem,
      durationSeconds: Math.round(rem / 1000),
      isNewEntry: true,
    };
  }

  return {
    startedAtMs: nowMs,
    expiresAtMs: nowMs + fullMs,
    durationSeconds: baseDurationSeconds,
    isNewEntry: true,
  };
}
