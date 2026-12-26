import { describe, expect, it } from 'vitest';
import { resolveTargetLocationMode } from '@/lib/gps-service';
import { evaluatePlayerZones, computeBbox } from '@/lib/geofence';
import { COMPLIANCE_REASON_LABELS, DEFAULT_GPS_SETTINGS } from '@/lib/constants';
import { complianceReasonSchema } from '@/lib/validation';
import { buildBackPlacardView } from '@/components/PrintableBadges';
import type { GeoZoneDoc, PrintableBadgeRecord } from '@/types/game';

describe('Wave-Only Manhunt Radar & Back-Mounted QR Placards', () => {
  it('1. default hunterVisibilityMode is WAVE_ONLY_LIVE and autoRevealAfterWave is false', () => {
    expect(DEFAULT_GPS_SETTINGS.hunterVisibilityMode).toBe('WAVE_ONLY_LIVE');
    expect(DEFAULT_GPS_SETTINGS.autoRevealAfterWave).toBe(false);
    expect(DEFAULT_GPS_SETTINGS.waveRadarRefreshSeconds).toBe(10);
    expect(DEFAULT_GPS_SETTINGS.waveEndLastPinGraceSeconds).toBe(0);
  });

  it('2. dark phase returns HIDDEN_DARK with no wave active (zero target coords)', () => {
    const res = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: null,
      waveEndLastPinGraceSeconds: 0,
      nowMs: 100_000,
    });
    expect(res.mode).toBe('HIDDEN_DARK');
    expect(res.waveActive).toBe(false);
    expect(res.waveNumber).toBeNull();
  });

  it('3. active wave enables LIVE_TARGET_WAVE strictly until wave.endsAtMs', () => {
    const active = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: { status: 'ACTIVE', endsAtMs: 50_000, waveNumber: 2 },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 49_999,
    });
    expect(active.mode).toBe('LIVE_TARGET_WAVE');
    expect(active.waveActive).toBe(true);
    expect(active.waveNumber).toBe(2);

    // Exact boundary (nowMs === endsAtMs) still live
    const exact = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: { status: 'ACTIVE', endsAtMs: 50_000, waveNumber: 2 },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 50_000,
    });
    expect(exact.mode).toBe('LIVE_TARGET_WAVE');
  });

  it('4. hard server cutoff 1ms past wave.endsAtMs drops back to HIDDEN_DARK', () => {
    const expired = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: { status: 'ACTIVE', endsAtMs: 50_000, waveNumber: 2 },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 50_001,
    });
    expect(expired.mode).toBe('HIDDEN_DARK');
    expect(expired.waveActive).toBe(false);
  });

  it('5. caller isRestricted blocks target location even during active wave', () => {
    const restricted = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: true,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: { status: 'ACTIVE', endsAtMs: 50_000, waveNumber: 2 },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 25_000,
    });
    expect(restricted.mode).toBe('HIDDEN_RESTRICTED');
    expect(restricted.waveActive).toBe(false);
  });

  it('6. Red Zone evaluation keeps enforcing silently while radar is dark', () => {
    const poly = [
      { lat: 26.8200, lng: 75.8600 },
      { lat: 26.8205, lng: 75.8600 },
      { lat: 26.8205, lng: 75.8605 },
      { lat: 26.8200, lng: 75.8605 },
    ];
    const zone: GeoZoneDoc = {
      id: 'red-1',
      name: 'Exam Block',
      shortCode: 'EXAM',
      type: 'RED_ZONE',
      polygon: poly,
      bbox: computeBbox(poly),
      linkedSectorId: null,
      active: true,
      enforcementOverride: 'DEFAULT',
      updatedAtMs: Date.now(),
      updatedBy: 'admin',
    };
    const evalRes = evaluatePlayerZones({
      point: { lat: 26.82025, lng: 75.86025 },
      accuracyMeters: 8,
      zones: [zone],
      lockedSectorIds: new Set(),
      maxAllowedAccuracyMeters: 35,
      redZoneEdgeBufferMeters: 0,
    });
    expect(evalRes.violatedZones).toHaveLength(1);
  });

  it('7. back-mounted placard view strictly excludes private joinCode / claimCode', () => {
    const record: PrintableBadgeRecord = {
      playerId: 'p1',
      badgeNumber: 42,
      publicCode: 'BLK-042',
      badgeVersion: 2,
      displayName: 'Aarav Sharma',
      rollOrRegNo: '23ESKCS001',
      branch: 'CSE',
      year: '3rd',
      joinCode: 'SECRET',
      qrToken: 'tok123',
      backupCode: '4829',
      claimQrPayload: 'BLK:CLAIM:SECRET',
      tagQrPayload: 'BLK:TAG:tok123',
      isDemo: false,
    };
    const back = buildBackPlacardView(record);
    expect(back.publicCode).toBe('BLK-042');
    expect(back.numeral).toBe('042');
    expect(Object.keys(back)).not.toContain('joinCode');
    expect(Object.keys(back)).not.toContain('claimQrPayload');
    expect(Object.keys(back)).not.toContain('tagQrPayload');
    expect(Object.keys(back)).not.toContain('backupCode');
    expect(JSON.stringify(back)).not.toContain('SECRET');
  });

  it('8. new back-placard compliance reasons & legacy DB enums both validate and render cleanly', () => {
    const reasons = [
      'BACK_QR_REMOVED',
      'BACK_QR_COVERED_OR_BAG',
      'WALL_PINNING_BLOCK',
      'WRISTBAND_REMOVED',
      'QR_COVERED_OR_HIDDEN',
    ] as const;
    for (const r of reasons) {
      expect(complianceReasonSchema.safeParse(r).success).toBe(true);
      expect(COMPLIANCE_REASON_LABELS[r]).toBeTruthy();
    }
  });
});
