import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeBbox,
  deterministicFuzzPoint,
  evaluatePlayerZones,
  evaluateTeleportSpoof,
  haversineMeters,
  isPointInPolygon,
} from '@/lib/geofence';
import {
  estimateFestDayGpsWrites,
  resolveRedZoneTransition,
  serializeRevealSnapshotForViewer,
} from '@/lib/gps-service';
import { planPlayerRemovalBridge } from '@/lib/game-engine';
import type { GeoZoneDoc, PlayerAdminDoc, RevealSnapshotDoc } from '@/types/game';

const SQUARE_RED_POLY = [
  { lat: 26.8200, lng: 75.8600 },
  { lat: 26.8205, lng: 75.8600 },
  { lat: 26.8205, lng: 75.8605 },
  { lat: 26.8200, lng: 75.8605 },
];

const OUTER_BOUNDARY_POLY = [
  { lat: 26.8190, lng: 75.8590 },
  { lat: 26.8220, lng: 75.8590 },
  { lat: 26.8220, lng: 75.8620 },
  { lat: 26.8190, lng: 75.8620 },
];

const CONCAVE_POLY = [
  { lat: 26.8200, lng: 75.8600 },
  { lat: 26.8210, lng: 75.8600 },
  { lat: 26.8210, lng: 75.8610 },
  { lat: 26.8205, lng: 75.8610 },
  { lat: 26.8205, lng: 75.8604 },
  { lat: 26.8202, lng: 75.8604 },
  { lat: 26.8202, lng: 75.8610 },
  { lat: 26.8200, lng: 75.8610 },
];

function makeZone(overrides: Partial<GeoZoneDoc>): GeoZoneDoc {
  const polygon = overrides.polygon ?? SQUARE_RED_POLY;
  return {
    id: overrides.id ?? 'zone-red',
    name: overrides.name ?? 'Exam Block',
    shortCode: overrides.shortCode ?? 'EXAM',
    type: overrides.type ?? 'RED_ZONE',
    polygon,
    bbox: computeBbox(polygon),
    linkedSectorId: overrides.linkedSectorId ?? null,
    active: overrides.active ?? true,
    enforcementOverride: overrides.enforcementOverride ?? 'DEFAULT',
    updatedAtMs: Date.now(),
    updatedBy: 'test',
  };
}

describe('GPS Geofence & Red Zone Restriction Engine', () => {
  it('1. handles inside, outside, edge/vertex, and concave polygons', () => {
    expect(isPointInPolygon({ lat: 26.82025, lng: 75.86025 }, SQUARE_RED_POLY)).toBe(true);
    expect(isPointInPolygon({ lat: 26.8210, lng: 75.8610 }, SQUARE_RED_POLY)).toBe(false);
    // Vertex/edge
    expect(isPointInPolygon({ lat: 26.8200, lng: 75.86025 }, SQUARE_RED_POLY)).toBe(true);
    // Concave notch is OUTSIDE
    expect(isPointInPolygon({ lat: 26.82035, lng: 75.8608 }, CONCAVE_POLY)).toBe(false);
    // Concave arm is INSIDE
    expect(isPointInPolygon({ lat: 26.82075, lng: 75.8608 }, CONCAVE_POLY)).toBe(true);

    // PLAY_BOUNDARY flags points outside outer campus boundary
    const boundary = makeZone({
      id: 'campus-outer',
      name: 'Campus Boundary',
      type: 'PLAY_BOUNDARY',
      polygon: OUTER_BOUNDARY_POLY,
    });
    const outRes = evaluatePlayerZones({
      point: { lat: 26.8180, lng: 75.8600 },
      accuracyMeters: 8,
      zones: [boundary],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(outRes.violatedZones).toHaveLength(1);
    expect(outRes.violatedZones[0].reason).toBe('OUTSIDE_PLAY_BOUNDARY');
  });

  it('2. accuracy-aware gate ignores high-drift fixes and accepts accurate ones', () => {
    const redZone = makeZone({});
    const noisy = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 60,
      zones: [redZone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(noisy.accuracyAccepted).toBe(false);
    expect(noisy.gpsStatus).toBe('LOW_ACCURACY');
    expect(noisy.violatedZones).toHaveLength(0);

    const sharp = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [redZone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(sharp.accuracyAccepted).toBe(true);
    expect(sharp.violatedZones).toHaveLength(1);
  });

  it('3. debounces live pings (1st warns, 2nd restricts) and supports immediate Wave Reveal hit=1', () => {
    const redZone = makeZone({});
    const insideEval = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [redZone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });

    const hit1 = resolveRedZoneTransition({
      currentRestricted: false,
      consecutiveRedZoneHits: 0,
      consecutiveSafeHits: 0,
      firstEnteredRedZoneAtMs: null,
      evalResult: insideEval,
      hitsRequired: 2,
      graceSeconds: 12,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'MARSHAL_OR_ADMIN_APPROVAL',
      nowMs: 1000,
    });
    expect(hit1.action).toBe('WARN_HIT');
    expect(hit1.nextRedHits).toBe(1);

    const hit2 = resolveRedZoneTransition({
      currentRestricted: false,
      consecutiveRedZoneHits: 1,
      consecutiveSafeHits: 0,
      firstEnteredRedZoneAtMs: 1000,
      evalResult: insideEval,
      hitsRequired: 2,
      graceSeconds: 12,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'MARSHAL_OR_ADMIN_APPROVAL',
      nowMs: 5000,
    });
    expect(hit2.action).toBe('RESTRICT_LOCK');

    // Wave Reveal sweep (hitsRequired: 1, graceSeconds: 0) restricts immediately
    const sweepHit = resolveRedZoneTransition({
      currentRestricted: false,
      consecutiveRedZoneHits: 0,
      consecutiveSafeHits: 0,
      firstEnteredRedZoneAtMs: null,
      evalResult: insideEval,
      hitsRequired: 1,
      graceSeconds: 0,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'MARSHAL_OR_ADMIN_APPROVAL',
      nowMs: 1000,
    });
    expect(sweepHit.action).toBe('RESTRICT_LOCK');
  });

  it('4. supports ELIMINATE_AND_BRIDGE transition including FINALE_1V1 winner crown', () => {
    const redZone = makeZone({ enforcementOverride: 'ELIMINATE_AND_BRIDGE' });
    const insideEval = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 6,
      zones: [redZone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    const t = resolveRedZoneTransition({
      currentRestricted: false,
      consecutiveRedZoneHits: 1,
      consecutiveSafeHits: 0,
      firstEnteredRedZoneAtMs: 1000,
      evalResult: insideEval,
      hitsRequired: 2,
      graceSeconds: 12,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'MARSHAL_OR_ADMIN_APPROVAL',
      nowMs: 20_000,
    });
    expect(t.action).toBe('ELIMINATE');

    const p2: Pick<PlayerAdminDoc, 'playerId' | 'status' | 'hunterId' | 'targetId'> = {
      playerId: 'p2',
      status: 'ALIVE',
      hunterId: 'p1',
      targetId: 'p1',
    };
    const bridge = planPlayerRemovalBridge(p2 as PlayerAdminDoc, 2, 'FINALE_1V1');
    expect(bridge.newAliveCount).toBe(1);
    expect(bridge.gameEnded).toBe(true);
    expect(bridge.newPhase).toBe('ENDED');
  });

  it('5. AUTO_ON_SAFE_RETURN releases strictly after 2 consecutive safe fixes with hysteresis', () => {
    const redZone = makeZone({});
    // ~25m south of Red Zone (outside >= 10m hysteresis)
    const safeEval = evaluatePlayerZones({
      point: { lat: 26.8197, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [redZone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(safeEval.safelyClearForAutoRelease).toBe(true);

    const firstSafe = resolveRedZoneTransition({
      currentRestricted: true,
      consecutiveRedZoneHits: 0,
      consecutiveSafeHits: 0,
      firstEnteredRedZoneAtMs: null,
      evalResult: safeEval,
      hitsRequired: 2,
      graceSeconds: 12,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'AUTO_ON_SAFE_RETURN',
      nowMs: 10_000,
    });
    expect(firstSafe.action).toBe('NONE');
    expect(firstSafe.nextSafeHits).toBe(1);

    const secondSafe = resolveRedZoneTransition({
      currentRestricted: true,
      consecutiveRedZoneHits: 0,
      consecutiveSafeHits: 1,
      firstEnteredRedZoneAtMs: null,
      evalResult: safeEval,
      hitsRequired: 2,
      graceSeconds: 12,
      globalEnforcementMode: 'LOCK_UNTIL_RELEASE',
      releaseMode: 'AUTO_ON_SAFE_RETURN',
      nowMs: 20_000,
    });
    expect(secondSafe.action).toBe('AUTO_RELEASE');
  });

  it('6. reveal serialization strips playerIds, never marks isHunter, and returns 410 after expiry', () => {
    const snapshot: RevealSnapshotDoc = {
      revealId: 'rev-1',
      triggeredBy: 'WAVE_CLOSE',
      startsAtMs: 1000,
      expiresAtMs: 11_000,
      durationSeconds: 10,
      identityMode: 'TARGET_HIGHLIGHTED',
      restrictedCount: 1,
      staleExcludedCount: 0,
      totalIncludedCount: 3,
      points: [
        { playerId: 'p1', publicCode: 'BLK-001', lat: 26.82, lng: 75.86, accuracyMeters: 8, isRestricted: false, isFresh: true, ephemId: 'e1' },
        { playerId: 'p2', publicCode: 'BLK-002', lat: 26.8202, lng: 75.8602, accuracyMeters: 8, isRestricted: true, isFresh: true, ephemId: 'e2' },
        { playerId: 'p3', publicCode: 'BLK-003', lat: 26.8204, lng: 75.8604, accuracyMeters: 8, isRestricted: false, isFresh: true, ephemId: 'e3' },
      ],
    };

    const playerRes = serializeRevealSnapshotForViewer({
      snapshot,
      viewer: 'PLAYER',
      callerPlayerId: 'p1',
      callerTargetId: 'p2',
      callerRestricted: false,
      nowMs: 5000,
    });
    expect(playerRes.ok).toBe(true);
    if (playerRes.ok) {
      const json = JSON.stringify(playerRes);
      expect(json).not.toContain('playerId');
      expect(json).not.toContain('isHunter');
      expect(json).not.toContain('BLK-001'); // default strips publicCode
      expect(playerRes.points.find((p) => p.ephemId === 'e1')?.isSelf).toBe(true);
      expect(playerRes.points.find((p) => p.ephemId === 'e2')?.isTarget).toBe(true);
      expect(playerRes.points.find((p) => p.ephemId === 'e3')?.isTarget).toBe(false);
    }

    // Display mode hides both isSelf and isTarget
    const displayRes = serializeRevealSnapshotForViewer({
      snapshot,
      viewer: 'DISPLAY',
      nowMs: 5000,
    });
    expect(displayRes.ok).toBe(true);
    if (displayRes.ok) {
      expect(displayRes.points.every((p) => !p.isSelf && !p.isTarget && !p.publicCode)).toBe(true);
    }

    // Expired (> expiresAt + 2000ms) -> 410 GONE
    const expiredRes = serializeRevealSnapshotForViewer({
      snapshot,
      viewer: 'PLAYER',
      nowMs: 13_001,
    });
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) expect(expiredRes.status).toBe(410);
  });

  it('7. linked sector turning LOCKED automatically activates its polygon as a RED_ZONE', () => {
    const linked = makeZone({
      id: 'sector-oat-poly',
      name: 'OAT Perimeter',
      type: 'SAFE_ZONE', // Not permanently red
      linkedSectorId: 'oat-perimeter',
      active: true,
    });
    const resOpen = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [linked],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(resOpen.violatedZones).toHaveLength(0);
    expect(resOpen.insideSafeZoneIds).toContain('sector-oat-poly');

    const resLocked = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [linked],
      lockedSectorIds: new Set(['oat-perimeter']),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(resLocked.violatedZones).toHaveLength(1);
    expect(resLocked.violatedZones[0].reason).toBe('LOCKED_SECTOR');
  });

  it('8. teleport / mock-GPS detector flags 200m jump in 5 seconds (40 m/s)', () => {
    const res = evaluateTeleportSpoof({
      prev: { lat: 26.8200, lng: 75.8600, accuracyMeters: 10, serverUpdatedAtMs: 1000 },
      next: { lat: 26.8218, lng: 75.8600, accuracyMeters: 10, serverUpdatedAtMs: 6000 },
      thresholdMps: 12,
    });
    expect(res.suspicious).toBe(true);
    expect(res.impliedSpeedMps).toBeGreaterThan(30);
  });

  it('9. deterministicFuzzPoint is stable inside a 60s window and shifts on next window', () => {
    const base = { lat: 26.8200, lng: 75.8600 };
    const a = deterministicFuzzPoint({ ...base, playerId: 'p1', windowBucket: 100, fuzzMeters: 40 });
    const b = deterministicFuzzPoint({ ...base, playerId: 'p1', windowBucket: 100, fuzzMeters: 40 });
    const c = deterministicFuzzPoint({ ...base, playerId: 'p1', windowBucket: 101, fuzzMeters: 40 });
    expect(a.lat).toBe(b.lat);
    expect(a.lng).toBe(b.lng);
    expect(a.lat !== c.lat || a.lng !== c.lng).toBe(true);
    expect(haversineMeters(base, a)).toBeLessThanOrEqual(41);
  });

  it('10. firestore.rules denies client reads/writes on private GPS collections & quota math is accurate', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toMatch(/match \/player_locations\/\{playerId\}\s*\{\s*allow read, write: if false;/);
    expect(rules).toMatch(/match \/reveal_snapshots\/\{revealId\}\s*\{\s*allow read, write: if false;/);
    expect(rules).toMatch(/match \/gps_settings\/\{docId\}\s*\{\s*allow read, write: if false;/);
    expect(rules).toMatch(/match \/geo_zones\/\{zoneId\}\s*\{\s*allow read: if true;\s*allow write: if false;/);

    const spark = estimateFestDayGpsWrites({ playerCount: 100, hours: 4, preset: 'SPARK_SAVER_60S' });
    expect(spark.totalWrites).toBe(24_000);
    expect(spark.exceedsSparkFreeTier).toBe(true);
  });
});
