import type { GeoPoint } from '@/types/game';

// ==============================================================================
// PURE BROWSER-SAFE GEOSPATIAL & BUFFER GEOMETRY MATH (ZERO NODE.JS IMPORTS)
// Used by both Node server (`geofence.ts`) and browser Leaflet/Canvas renderers.
// ==============================================================================

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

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

export function toLocalMetersXY(p: GeoPoint, origin: GeoPoint): { x: number; y: number } {
  const cosLat = Math.cos(origin.lat * DEG_TO_RAD) || 1;
  return {
    x: (p.lng - origin.lng) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat,
    y: (p.lat - origin.lat) * DEG_TO_RAD * EARTH_RADIUS_M,
  };
}

export function fromLocalMetersXY(xy: { x: number; y: number }, origin: GeoPoint): GeoPoint {
  const cosLat = Math.cos(origin.lat * DEG_TO_RAD) || 1;
  return {
    lat: origin.lat + (xy.y / EARTH_RADIUS_M) * RAD_TO_DEG,
    lng: origin.lng + (xy.x / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG,
  };
}

export function polygonCentroid(polygon: GeoPoint[]): GeoPoint {
  if (polygon.length === 0) return { lat: 0, lng: 0 };
  let sumLat = 0;
  let sumLng = 0;
  for (const p of polygon) {
    sumLat += p.lat;
    sumLng += p.lng;
  }
  return { lat: sumLat / polygon.length, lng: sumLng / polygon.length };
}

/**
 * Signed area in local meters²: positive = CCW, negative = CW.
 */
function signedAreaLocal(pts: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/**
 * Miter-clamped offset polygon generator (`offsetMeters > 0` = outward, `< 0` = inward).
 * Normalizes winding order first so normals ALWAYS point outward regardless of CW/CCW drawing!
 * Clamps acute corners (`miterLimit = 2.0`) so triangles never shoot spikes across campus.
 */
function offsetPolygonMeters(polygon: GeoPoint[], offsetMeters: number): GeoPoint[] {
  if (polygon.length < 3 || Math.abs(offsetMeters) < 0.05) return polygon;
  const origin = polygonCentroid(polygon);
  let pts = polygon.map((p) => toLocalMetersXY(p, origin));

  // Ensure CCW winding so outward normal for edge (a->b) is (dy, -dx)
  const area = signedAreaLocal(pts);
  if (area < 0) pts = [...pts].reverse();

  const n = pts.length;
  const normals: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    normals.push({ x: dy / len, y: -dx / len });
  }

  const miterLimit = 2.0 * Math.abs(offsetMeters);
  const out: GeoPoint[] = [];
  for (let i = 0; i < n; i++) {
    const nPrev = normals[(i - 1 + n) % n];
    const nCurr = normals[i];
    const bx = nPrev.x + nCurr.x;
    const by = nPrev.y + nCurr.y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-4) {
      out.push(
        fromLocalMetersXY(
          { x: pts[i].x + nCurr.x * offsetMeters, y: pts[i].y + nCurr.y * offsetMeters },
          origin
        )
      );
      continue;
    }
    const dirX = bx / bLen;
    const dirY = by / bLen;
    const cosHalf = dirX * nCurr.x + dirY * nCurr.y;
    let dist = Math.abs(cosHalf) > 0.1 ? offsetMeters / cosHalf : Math.sign(offsetMeters) * miterLimit;
    if (Math.abs(dist) > miterLimit) {
      // Smooth bevel fallback instead of long spike
      out.push(
        fromLocalMetersXY(
          { x: pts[i].x + nPrev.x * offsetMeters, y: pts[i].y + nPrev.y * offsetMeters },
          origin
        )
      );
      out.push(
        fromLocalMetersXY(
          { x: pts[i].x + nCurr.x * offsetMeters, y: pts[i].y + nCurr.y * offsetMeters },
          origin
        )
      );
      continue;
    }
    out.push(
      fromLocalMetersXY({ x: pts[i].x + dirX * dist, y: pts[i].y + dirY * dist }, origin)
    );
  }
  return out;
}

export function buildOuterBufferPolygon(
  polygon: GeoPoint[],
  bufferMeters: number
): GeoPoint[] {
  return offsetPolygonMeters(polygon, Math.max(0, bufferMeters));
}

export function buildInnerWarningStripRing(
  boundaryPolygon: GeoPoint[],
  insetMeters: number
): { outer: GeoPoint[]; inner: GeoPoint[] } {
  return {
    outer: boundaryPolygon,
    inner: offsetPolygonMeters(boundaryPolygon, -Math.max(0, insetMeters)),
  };
}
