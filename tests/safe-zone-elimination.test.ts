import { describe, expect, it } from 'vitest';
import {
  computeBbox,
  evaluateSafeZoneViolations,
  minDistanceToPolygonEdgeMeters,
} from '@/lib/geofence';
import {
  assertCycleInvariants,
  planLateJoinSplice,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import {
  DEFAULT_GPS_SETTINGS,
  TAG_ALLOWED_PHASES,
} from '@/lib/constants';
import {
  adminRestorePlayerSchema,
  adminSafeZoneEliminateSchema,
  safeZoneExemptSchema,
} from '@/lib/validation';
import type { GeoZoneDoc, PlayerAdminDoc } from '@/types/game';

const SAFE_POLY = [
  { lat: 26.8200, lng: 75.8600 },
  { lat: 26.8205, lng: 75.8600 },
  { lat: 26.8205, lng: 75.8605 },
  { lat: 26.8200, lng: 75.8605 },
];

function makeSafeZone(overrides: Partial<GeoZoneDoc> = {}): GeoZoneDoc {
  const polygon = overrides.polygon ?? SAFE_POLY;
  return {
    id: overrides.id ?? 'sz-lib',
    name: overrides.name ?? 'Gyandan Library',
    shortCode: overrides.shortCode ?? 'LIB',
    type: 'SAFE_ZONE',
    polygon,
    bbox: computeBbox(polygon),
    linkedSectorId: overrides.linkedSectorId ?? null,
    active: overrides.active ?? true,
    enforcementOverride: overrides.enforcementOverride ?? 'DEFAULT',
    updatedAtMs: Date.now(),
    updatedBy: 'test',
  };
}

describe('Immediate Safe Zone Elimination Engine', () => {
  it('1. default global policy is ELIMINATE_IMMEDIATELY with 25m max acc and 3m edge buffer', () => {
    expect(DEFAULT_GPS_SETTINGS.safeZonePolicy).toBe('ELIMINATE_IMMEDIATELY');
    expect(DEFAULT_GPS_SETTINGS.safeZoneMaxAccuracyMeters).toBe(25);
    expect(DEFAULT_GPS_SETTINGS.safeZoneEdgeBufferMeters).toBe(3);
    expect(DEFAULT_GPS_SETTINGS.safeZoneLiveHitsRequired).toBe(1);
    expect(DEFAULT_GPS_SETTINGS.dualFinalistViolationMode).toBe('ADMIN_REVIEW');
  });

  it('2. accurate ping inside ELIMINATE_IMMEDIATELY Safe Zone triggers violation', () => {
    const res = evaluateSafeZoneViolations({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 10,
      zones: [makeSafeZone()],
      globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY',
      safeZoneMaxAccuracyMeters: 25,
      safeZoneEdgeBufferMeters: 3,
    });
    expect(res.accuracyAccepted).toBe(true);
    expect(res.enforcedHits).toHaveLength(1);
    expect(res.enforcedHits[0].effectivePolicy).toBe('ELIMINATE_IMMEDIATELY');
  });

  it('3. active phase guard excludes LOBBY, HEAD_START, PAUSED, ENDED', () => {
    expect(TAG_ALLOWED_PHASES.has('OPEN_HUNT')).toBe(true);
    expect(TAG_ALLOWED_PHASES.has('SHRINKING_ZONE')).toBe(true);
    expect(TAG_ALLOWED_PHASES.has('FINALE_1V1')).toBe(true);
    expect(TAG_ALLOWED_PHASES.has('LOBBY')).toBe(false);
    expect(TAG_ALLOWED_PHASES.has('HEAD_START')).toBe(false);
    expect(TAG_ALLOWED_PHASES.has('PAUSED')).toBe(false);
    expect(TAG_ALLOWED_PHASES.has('ENDED')).toBe(false);
  });

  it('4. per-zone override NON_TAG_ONLY prevents elimination even when global default is ELIMINATE_IMMEDIATELY', () => {
    const desk = makeSafeZone({
      id: 'sz-desk',
      name: 'Water Station',
      enforcementOverride: 'NON_TAG_ONLY',
    });
    const res = evaluateSafeZoneViolations({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [desk],
      globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY',
      safeZoneMaxAccuracyMeters: 25,
      safeZoneEdgeBufferMeters: 3,
    });
    expect(res.insideAnySafeZone).toBe(true);
    expect(res.enforcedHits).toHaveLength(0);
    expect(res.lowAccuracyZoneHit).toBeNull();
  });

  it('5. low-accuracy fix (50m > 25m) skips elimination and flags lowAccuracyZoneHit for review', () => {
    const res = evaluateSafeZoneViolations({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 50,
      zones: [makeSafeZone()],
      globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY',
      safeZoneMaxAccuracyMeters: 25,
      safeZoneEdgeBufferMeters: 3,
    });
    expect(res.accuracyAccepted).toBe(false);
    expect(res.enforcedHits).toHaveLength(0);
    expect(res.lowAccuracyZoneHit?.zoneId).toBe('sz-lib');
  });

  it('6. inner edge buffer (3m) skips a point ~1.5m inside edge and catches >= 4m inside', () => {
    // 0.0000135 deg lat ≈ 1.5m north of south edge (26.8200)
    const nearEdge = { lat: 26.8200135, lng: 75.86025 };
    expect(minDistanceToPolygonEdgeMeters(nearEdge, SAFE_POLY).distanceMeters).toBeLessThan(3);

    const skipped = evaluateSafeZoneViolations({
      point: nearEdge,
      accuracyMeters: 8,
      zones: [makeSafeZone()],
      globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY',
      safeZoneMaxAccuracyMeters: 25,
      safeZoneEdgeBufferMeters: 3,
    });
    expect(skipped.enforcedHits).toHaveLength(0);

    // 0.00005 deg lat ≈ 5.5m north of south edge
    const deep = { lat: 26.82005, lng: 75.86025 };
    const caught = evaluateSafeZoneViolations({
      point: deep,
      accuracyMeters: 8,
      zones: [makeSafeZone()],
      globalSafeZonePolicy: 'ELIMINATE_IMMEDIATELY',
      safeZoneMaxAccuracyMeters: 25,
      safeZoneEdgeBufferMeters: 3,
    });
    expect(caught.enforcedHits).toHaveLength(1);
  });

  it('7. sequential batch removal of 3 players maintains a valid single Hamiltonian cycle', () => {
    const ids = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'];
    const map = new Map<string, Pick<PlayerAdminDoc, 'playerId' | 'status' | 'hunterId' | 'targetId'>>();
    ids.forEach((id, i) => {
      map.set(id, {
        playerId: id,
        status: 'ALIVE',
        hunterId: ids[(i - 1 + ids.length) % ids.length],
        targetId: ids[(i + 1) % ids.length],
      });
    });

    // Sequentially remove p1, p2, p4
    for (const victimId of ['p1', 'p2', 'p4']) {
      const aliveCount = Array.from(map.values()).filter((p) => p.status === 'ALIVE').length;
      const victim = map.get(victimId)!;
      const plan = planPlayerRemovalBridge(victim as PlayerAdminDoc, aliveCount, 'OPEN_HUNT');
      victim.status = 'DISQUALIFIED';
      victim.hunterId = null;
      victim.targetId = null;
      if (plan.prevId) map.get(plan.prevId)!.targetId = plan.prevNewTargetId;
      if (plan.nextId) map.get(plan.nextId)!.hunterId = plan.nextNewHunterId;
    }

    const remaining = Array.from(map.values())
      .filter((p) => p.status === 'ALIVE')
      .map((p) => ({
        playerId: p.playerId,
        targetId: p.targetId!,
        hunterId: p.hunterId!,
      }));
    expect(remaining).toHaveLength(3);
    expect(() => assertCycleInvariants(remaining)).not.toThrow();
  });

  it('8. restorePlayerIntoLoop splice re-inserts a wrongfully eliminated player into a valid cycle', () => {
    const anchor = {
      playerId: 'p0',
      status: 'ALIVE' as const,
      targetId: 'p3',
    };
    const splice = planLateJoinSplice(anchor as PlayerAdminDoc, 'p2');
    expect(splice.anchorNewTargetId).toBe('p2');
    expect(splice.lateJoinerHunterId).toBe('p0');
    expect(splice.lateJoinerTargetId).toBe('p3');
    expect(splice.previousTargetNewHunterId).toBe('p2');

    const loop = [
      { playerId: 'p0', targetId: 'p2', hunterId: 'p3' },
      { playerId: 'p2', targetId: 'p3', hunterId: 'p0' },
      { playerId: 'p3', targetId: 'p0', hunterId: 'p2' },
    ];
    expect(() => assertCycleInvariants(loop)).not.toThrow();
  });

  it('9. Zod strict schemas validate exemptions, manual safe-zone elimination, and restore', () => {
    expect(safeZoneExemptSchema.safeParse({ durationMinutes: 10, reason: 'WASHROOM' }).success).toBe(true);
    expect(safeZoneExemptSchema.safeParse({ durationMinutes: 20, reason: 'WASHROOM' }).success).toBe(false);
    expect(safeZoneExemptSchema.safeParse({ durationMinutes: 10, reason: 'WASHROOM', extra: true }).success).toBe(false);
    expect(adminSafeZoneEliminateSchema.safeParse({ zoneId: 'sz-1' }).success).toBe(true);
    expect(adminRestorePlayerSchema.safeParse({ note: 'GPS drift' }).success).toBe(true);
  });
});
