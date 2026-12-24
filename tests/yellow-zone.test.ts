import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildInnerWarningStripRing,
  buildOuterBufferPolygon,
  computeBbox,
  computeNextYellowTimer,
  distancePointToPolygonMeters,
  evaluateConcentricZones,
} from '@/lib/geofence';
import type { GeoPoint, GeoZoneDoc } from '@/types/game';

const ORIGIN_LAT = 26.821;
const ORIGIN_LNG = 75.864;
const M_PER_LAT = 111_195;
const M_PER_LNG = M_PER_LAT * Math.cos((ORIGIN_LAT * Math.PI) / 180);

function ptMeters(xEastM: number, yNorthM: number): GeoPoint {
  return {
    lat: ORIGIN_LAT + yNorthM / M_PER_LAT,
    lng: ORIGIN_LNG + xEastM / M_PER_LNG,
  };
}

function makeZone(overrides: Partial<GeoZoneDoc> & { id: string; polygon: GeoPoint[] }): GeoZoneDoc {
  return {
    name: overrides.id,
    shortCode: overrides.id.toUpperCase().slice(0, 6),
    type: 'RED_ZONE',
    bbox: computeBbox(overrides.polygon),
    linkedSectorId: null,
    active: true,
    enforcementOverride: 'DEFAULT',
    updatedAtMs: 1000,
    updatedBy: 'test',
    ...overrides,
  };
}

// 40m x 40m Red Zone centered at (0..40, 0..40)
const RED_BOX = makeZone({
  id: 'red-1',
  name: 'Admin Block',
  type: 'RED_ZONE',
  polygon: [ptMeters(0, 0), ptMeters(40, 0), ptMeters(40, 40), ptMeters(0, 40)],
});

// Concave L-shaped polygon (testing zero corner spike false hits!)
const L_SHAPE = makeZone({
  id: 'red-l',
  name: 'L-Wing',
  type: 'RED_ZONE',
  polygon: [
    ptMeters(0, 0),
    ptMeters(40, 0),
    ptMeters(40, 15),
    ptMeters(15, 15),
    ptMeters(15, 40),
    ptMeters(0, 40),
  ],
});

// 200m x 200m Play Boundary (-100..100, -100..100)
const BOUNDARY = makeZone({
  id: 'bnd-1',
  name: 'Campus Grounds',
  type: 'PLAY_BOUNDARY',
  polygon: [
    ptMeters(-100, -100),
    ptMeters(100, -100),
    ptMeters(100, 100),
    ptMeters(-100, 100),
  ],
});

// Non-Tag Water Desk (should NEVER wrap in Yellow elimination zone!)
const WATER_DESK = makeZone({
  id: 'desk-1',
  name: 'Water Station',
  type: 'SAFE_ZONE',
  enforcementOverride: 'NON_TAG_ONLY',
  polygon: [ptMeters(60, 0), ptMeters(70, 0), ptMeters(70, 10), ptMeters(60, 10)],
});

const ENFORCED_SAFE = makeZone({
  id: 'lib-1',
  name: 'Central Library',
  type: 'SAFE_ZONE',
  enforcementOverride: 'ELIMINATE_IMMEDIATELY',
  polygon: [ptMeters(-60, 0), ptMeters(-30, 0), ptMeters(-30, 30), ptMeters(-60, 30)],
});

describe('Concentric Yellow Warning Zones & Direct Inner-Zone Elimination', () => {
  it('1. auto-buffer detects 8m outside as YELLOW_BUFFER, 14m outside as CLEAR, with no concave corner spike', () => {
    expect(Math.round(distancePointToPolygonMeters(ptMeters(48, 20), RED_BOX.polygon))).toBe(8);
    expect(Math.round(distancePointToPolygonMeters(ptMeters(54, 20), RED_BOX.polygon))).toBe(14);

    const hit = evaluateConcentricZones({
      point: ptMeters(48, 20),
      accuracyMeters: 8,
      zones: [RED_BOX],
      settings: { defaultYellowBufferMeters: 12 },
    });
    expect(hit.status).toBe('YELLOW_BUFFER');
    if (hit.status === 'YELLOW_BUFFER') {
      expect(hit.sourceZoneId).toBe('red-1');
      expect(hit.escapeCardinal).toBe('E');
    }

    const clear = evaluateConcentricZones({
      point: ptMeters(56, 20),
      accuracyMeters: 8,
      zones: [RED_BOX],
      settings: { defaultYellowBufferMeters: 12, yellowExitHysteresisMeters: 3 },
    });
    expect(clear.status).toBe('CLEAR');
    if (clear.status === 'CLEAR') expect(clear.clearPastYellowHysteresis).toBe(true);

    // Inside empty notch of L-shape far from edges (>12m from legs)
    const notchClear = evaluateConcentricZones({
      point: ptMeters(32, 32),
      accuracyMeters: 8,
      zones: [L_SHAPE],
      settings: { defaultYellowBufferMeters: 12 },
    });
    expect(notchClear.status).toBe('CLEAR');
  });

  it('2. detects PLAY_BOUNDARY inner warning strip (6m inside) and direct breach (2m outside)', () => {
    const insideStrip = evaluateConcentricZones({
      point: ptMeters(94, 0), // 6m inside 100m boundary (strip = 10m)
      accuracyMeters: 8,
      zones: [BOUNDARY],
      settings: { boundaryYellowBufferMeters: 10 },
    });
    expect(insideStrip.status).toBe('YELLOW_BUFFER');
    if (insideStrip.status === 'YELLOW_BUFFER') {
      expect(insideStrip.sourceZoneType).toBe('PLAY_BOUNDARY');
      expect(insideStrip.escapeCardinal).toBe('W');
    }

    const outsideBreach = evaluateConcentricZones({
      point: ptMeters(102, 0), // 2m outside boundary
      accuracyMeters: 8,
      zones: [BOUNDARY],
      settings: { boundaryYellowBufferMeters: 10, redZoneEdgeBufferMeters: 0 },
    });
    expect(outsideBreach.status).toBe('INNER_BREACH');
    if (outsideBreach.status === 'INNER_BREACH') {
      expect(outsideBreach.zoneType).toBe('PLAY_BOUNDARY');
      expect(outsideBreach.effectiveEnforcement).toBe('ELIMINATE_AND_BRIDGE');
    }
  });

  it('3. inner core ALWAYS wins over outer Yellow buffer (immediate elimination)', () => {
    const insideRed = evaluateConcentricZones({
      point: ptMeters(20, 20),
      accuracyMeters: 8,
      zones: [RED_BOX],
      settings: { defaultYellowBufferMeters: 12, redZoneEdgeBufferMeters: 0 },
    });
    expect(insideRed.status).toBe('INNER_BREACH');
    if (insideRed.status === 'INNER_BREACH') {
      expect(insideRed.zoneType).toBe('RED_ZONE');
    }

    const insideLib = evaluateConcentricZones({
      point: ptMeters(-45, 15),
      accuracyMeters: 8,
      zones: [ENFORCED_SAFE],
      settings: { safeZoneMaxAccuracyMeters: 25, safeZoneEdgeBufferMeters: 3 },
    });
    expect(insideLib.status).toBe('INNER_BREACH');
    if (insideLib.status === 'INNER_BREACH') {
      expect(insideLib.zoneType).toBe('SAFE_ZONE');
      expect(insideLib.effectiveEnforcement).toBe('ELIMINATE_IMMEDIATELY');
    }
  });

  it('4. enforces exit hysteresis (13m stays not-yet-cleared vs 16m cleared)', () => {
    const edge = evaluateConcentricZones({
      point: ptMeters(53.5, 20), // 1.5m past 12m buffer (< 3m hysteresis)
      accuracyMeters: 8,
      zones: [RED_BOX],
      settings: { defaultYellowBufferMeters: 12, yellowExitHysteresisMeters: 3 },
    });
    expect(edge.status).toBe('CLEAR');
    if (edge.status === 'CLEAR') expect(edge.clearPastYellowHysteresis).toBe(false);

    const safe = evaluateConcentricZones({
      point: ptMeters(56, 20), // 4m past buffer (>= 3m hysteresis)
      accuracyMeters: 8,
      zones: [RED_BOX],
      settings: { defaultYellowBufferMeters: 12, yellowExitHysteresisMeters: 3 },
    });
    expect(safe.status).toBe('CLEAR');
    if (safe.status === 'CLEAR') expect(safe.clearPastYellowHysteresis).toBe(true);
  });

  it('5. anti-edge-dancing resumes remaining time on quick re-entry and resets after cooldown', () => {
    const quick = computeNextYellowTimer({
      existing: null,
      lastExitedYellowAtMs: 12_000,
      lastYellowRemainingMs: 8_000,
      baseDurationSeconds: 20,
      policy: 'RESUME_ON_QUICK_REENTRY',
      reentryCooldownSeconds: 15,
      nowMs: 17_000, // 5s later (<= 15s cooldown)
    });
    expect(quick.expiresAtMs - quick.startedAtMs).toBe(8_000);
    expect(quick.isNewEntry).toBe(true);

    const fresh = computeNextYellowTimer({
      existing: null,
      lastExitedYellowAtMs: 12_000,
      lastYellowRemainingMs: 8_000,
      baseDurationSeconds: 20,
      policy: 'RESUME_ON_QUICK_REENTRY',
      reentryCooldownSeconds: 15,
      nowMs: 32_000, // 20s later (> 15s cooldown)
    });
    expect(fresh.expiresAtMs - fresh.startedAtMs).toBe(20_000);
  });

  it('6. overlapping Yellow Zones preserve the earlier expiry timestamp (never extend)', () => {
    const overlap = computeNextYellowTimer({
      existing: {
        active: true,
        startedAtMs: 1_000,
        expiresAtMs: 21_000,
        durationSeconds: 20,
      },
      baseDurationSeconds: 20,
      policy: 'RESET_EACH_ENTRY',
      reentryCooldownSeconds: 15,
      nowMs: 15_000,
    });
    expect(overlap.expiresAtMs).toBe(21_000);
    expect(overlap.isNewEntry).toBe(false);
  });

  it('7. NON_TAG_ONLY desk produces zero Yellow Zone & exempt players skip Safe Zone yellow buffer', () => {
    const nearDesk = evaluateConcentricZones({
      point: ptMeters(74, 5), // 4m outside Water Desk
      accuracyMeters: 8,
      zones: [WATER_DESK],
      settings: { defaultYellowBufferMeters: 12 },
    });
    expect(nearDesk.status).toBe('CLEAR');

    const exemptNearLib = evaluateConcentricZones({
      point: ptMeters(-25, 15), // 5m outside Central Library
      accuracyMeters: 8,
      zones: [ENFORCED_SAFE],
      exemptFromSafeZones: true,
      settings: { defaultYellowBufferMeters: 12 },
    });
    expect(exemptNearLib.status).toBe('CLEAR');
  });

  it('8. low-accuracy fixes (> 28m) return LOW_ACCURACY without starting or clearing timers', () => {
    const noisy = evaluateConcentricZones({
      point: ptMeters(20, 20),
      accuracyMeters: 45,
      zones: [RED_BOX],
      settings: { yellowMaxAccuracyMeters: 28 },
    });
    expect(noisy.status).toBe('LOW_ACCURACY');
  });

  it('9. builds clean outer buffer polygon and inner warning strip ring regardless of CW/CCW winding', () => {
    const ccwOuter = buildOuterBufferPolygon(RED_BOX.polygon, 12);
    const cwOuter = buildOuterBufferPolygon([...RED_BOX.polygon].reverse(), 12);
    expect(ccwOuter.length).toBeGreaterThanOrEqual(4);
    expect(cwOuter.length).toBeGreaterThanOrEqual(4);

    // Every generated vertex lies outside the original box
    expect(Math.max(...ccwOuter.map((p) => p.lat))).toBeGreaterThan(
      Math.max(...RED_BOX.polygon.map((p) => p.lat))
    );
    expect(Math.max(...cwOuter.map((p) => p.lat))).toBeGreaterThan(
      Math.max(...RED_BOX.polygon.map((p) => p.lat))
    );

    const strip = buildInnerWarningStripRing(BOUNDARY.polygon, 10);
    expect(strip.outer.length).toBe(4);
    expect(strip.inner.length).toBe(4);
    expect(Math.max(...strip.inner.map((p) => p.lat))).toBeLessThan(
      Math.max(...strip.outer.map((p) => p.lat))
    );
  });

  it('10. CUMULATIVE_MATCH_BANK policy deducts prior Yellow usage across separate entries', () => {
    const banked = computeNextYellowTimer({
      existing: null,
      yellowCumulativeMsUsed: 11_000,
      baseDurationSeconds: 20,
      policy: 'CUMULATIVE_MATCH_BANK',
      reentryCooldownSeconds: 0,
      nowMs: 50_000,
    });
    expect(banked.expiresAtMs - banked.startedAtMs).toBe(9_000);
  });

  it('11. static audit: firestore.indexes.json contains yellowZoneState.active + expiresAtMs index', () => {
    const idx = fs.readFileSync(path.join(process.cwd(), 'firestore.indexes.json'), 'utf8');
    expect(idx).toContain('yellowZoneState.active');
    expect(idx).toContain('yellowZoneState.expiresAtMs');
  });

  it('12. static audit: yellow-zone-service handles pause freeze, resume, and dual-finalist guard', () => {
    const svc = fs.readFileSync(path.join(process.cwd(), 'src/lib/yellow-zone-service.ts'), 'utf8');
    expect(svc).toContain('freezeYellowTimersOnPause');
    expect(svc).toContain('resumeYellowTimersFromPause');
    expect(svc).toContain('handleDualFinalistZoneViolation');
    expect(svc).toContain('YELLOW_ZONE_TIMEOUT');
  });
});
