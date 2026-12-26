import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyPlayerLiveness,
  getLivenessTimeoutCopy,
  isLivenessTimeoutMethod,
  planGpsOffTimer,
  planLivenessRecovery,
  resolveEffectiveStaleAfterSeconds,
} from '@/lib/liveness-watchdog';
import { LIVENESS_PROJECTION_FIELDS } from '@/lib/location-store';
import { buildCastFeedPayload } from '@/lib/caster-engine';
import { DEFAULT_GPS_SETTINGS } from '@/lib/constants';
import { planPlayerRemovalBridge } from '@/lib/game-engine';
import type { GameStatePublic, PlayerAdminDoc, PlayerLocationDoc } from '@/types/game';

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

function makePlayer(overrides: Partial<PlayerAdminDoc> = {}): PlayerAdminDoc {
  return {
    playerId: 'p1',
    badgeNumber: 1,
    uid: 'u1',
    displayName: 'Aarav Sharma',
    rollOrRegNo: '23ESKCS001',
    branch: 'CSE',
    year: '3rd',
    joinCode: 'ABC123',
    status: 'ALIVE',
    rulesAcceptedAtMs: 1_000,
    qrToken: 'tok1',
    backupCode: '1234',
    backupCodeHash: 'hash1',
    targetId: 'p2',
    hunterId: 'p3',
    tagsCount: 2,
    lastTagAtMs: 2_000,
    lastSectorId: 'main-ground',
    lastCheckInWaveNumber: 1,
    isPingExposed: false,
    exposedAtMs: null,
    checkedInAtMs: 1_000,
    eliminatedAtMs: null,
    eliminatedById: null,
    eliminatedByName: null,
    eliminationMethod: null,
    eliminationSectorId: null,
    eliminationWaveNumber: null,
    eliminationEventId: null,
    failedCodeAttempts: 0,
    failedCodeWindowStartMs: 0,
    codeLockoutUntilMs: null,
    isDemo: false,
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
    ...overrides,
  };
}

function makeLoc(overrides: Partial<PlayerLocationDoc> = {}): PlayerLocationDoc {
  return {
    playerId: 'p1',
    lat: 26.82,
    lng: 75.86,
    accuracyMeters: 10,
    clientTimestampMs: 10_000,
    serverUpdatedAtMs: 10_000,
    lastSeenAtMs: 10_000,
    insideZoneIds: [],
    insideSafeZoneIds: [],
    consecutiveRedZoneHits: 0,
    firstEnteredRedZoneAtMs: null,
    consecutiveSafeHits: 0,
    lastAccuracyAccepted: true,
    lastDistanceJumpMeters: 0,
    lastSpeedMps: 0,
    gpsStatus: 'OK',
    gpsHealth: 'OK',
    lastClientEvent: 'PING_OK',
    isDemo: false,
    ...overrides,
  };
}

const baseSettings = {
  ...DEFAULT_GPS_SETTINGS,
  livenessWatchdogEnabled: true,
  gpsOffTimeoutSeconds: 300,
  offlineTimeoutSeconds: 300,
  appClosedTimeoutSeconds: 300,
  staleWarningAfterSeconds: 75,
  livenessGraceSeconds: 10,
  livenessReentryCooldownSeconds: 60,
};

describe('classifyPlayerLiveness — all 3 disconnect vectors & rules', () => {
  it('classifies healthy fresh fix as ONLINE_ACTIVE', () => {
    const res = classifyPlayerLiveness({
      loc: makeLoc({ lastSeenAtMs: 100_000, gpsHealth: 'OK' }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 120_000,
    });
    expect(res.displayStatus).toBe('ONLINE_ACTIVE');
    expect(res.isExpired).toBe(false);
    expect(res.remainingSeconds).toBeNull();
  });

  it('classifies fresh heartbeat + GPS_DENIED as GPS_OFF_COUNTDOWN', () => {
    const res = classifyPlayerLiveness({
      loc: makeLoc({
        lastSeenAtMs: 100_000,
        gpsHealth: 'PERMISSION_DENIED',
        gpsOffStartedAtMs: 80_000,
        gpsOffExpiresAtMs: 380_000,
      }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 110_000,
    });
    expect(res.displayStatus).toBe('GPS_OFF_COUNTDOWN');
    expect(res.activeCountdownType).toBe('GPS_OFF_TIMEOUT');
    expect(res.remainingSeconds).toBe(270);
    expect(res.isExpired).toBe(false);
  });

  it('classifies stale player with PAGE_CLOSED beacon as APP_CLOSED_COUNTDOWN', () => {
    const res = classifyPlayerLiveness({
      loc: makeLoc({
        lastSeenAtMs: 10_000,
        lastClientEvent: 'PAGE_CLOSED',
        pageHiddenAtMs: 10_000,
      }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 110_000,
    });
    expect(res.displayStatus).toBe('APP_CLOSED_COUNTDOWN');
    expect(res.activeCountdownType).toBe('APP_CLOSED_TIMEOUT');
    expect(res.remainingSeconds).toBe(200);
  });

  it('classifies stale player without close beacon as OFFLINE_COUNTDOWN', () => {
    const res = classifyPlayerLiveness({
      loc: makeLoc({
        lastSeenAtMs: 10_000,
        lastClientEvent: 'PING_OK',
      }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 110_000,
    });
    expect(res.displayStatus).toBe('OFFLINE_COUNTDOWN');
    expect(res.activeCountdownType).toBe('OFFLINE_TIMEOUT');
    expect(res.remainingSeconds).toBe(200);
  });

  it('enforces exact 300s + 10s grace boundary (299s alive, 311s expired)', () => {
    const t0 = 1_000_000;
    const at299 = classifyPlayerLiveness({
      loc: makeLoc({ lastSeenAtMs: t0 }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: t0 + 299_000,
    });
    expect(at299.isExpired).toBe(false);
    expect(at299.remainingSeconds).toBe(1);

    const at309 = classifyPlayerLiveness({
      loc: makeLoc({ lastSeenAtMs: t0 }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: t0 + 309_000,
    });
    expect(at309.isExpired).toBe(false);

    const at311 = classifyPlayerLiveness({
      loc: makeLoc({ lastSeenAtMs: t0 }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: t0 + 311_000,
    });
    expect(at311.isExpired).toBe(true);
    expect(at311.activeCountdownType).toBe('OFFLINE_TIMEOUT');
  });

  it('enforces EARLIEST expiring timestamp when GPS_OFF starts before going OFFLINE', () => {
    // GPS off at t=0 (expires t=300s), goes offline at t=180s (would expire t=480s)
    const res = classifyPlayerLiveness({
      loc: makeLoc({
        gpsHealth: 'PERMISSION_DENIED',
        gpsOffStartedAtMs: 0,
        gpsOffExpiresAtMs: 300_000,
        lastSeenAtMs: 180_000,
        lastClientEvent: 'HEARTBEAT',
      }),
      player: makePlayer(),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 315_000,
    });
    expect(res.displayStatus).toBe('GPS_OFF_COUNTDOWN');
    expect(res.expiresAtMs).toBe(300_000);
    expect(res.isExpired).toBe(true);
  });

  it('ignores non-hunting phases and respects active liveness exemption', () => {
    const expiredLoc = makeLoc({ lastSeenAtMs: 0 });
    for (const phase of ['LOBBY', 'HEAD_START', 'PAUSED', 'ENDED'] as const) {
      const res = classifyPlayerLiveness({
        loc: expiredLoc,
        player: makePlayer(),
        settings: baseSettings,
        phase,
        serverNow: 999_000,
      });
      expect(res.displayStatus).toBe('ONLINE_ACTIVE');
      expect(res.isExpired).toBe(false);
    }

    const exempt = classifyPlayerLiveness({
      loc: expiredLoc,
      player: makePlayer({ livenessExemptUntilMs: 1_200_000 }),
      settings: baseSettings,
      phase: 'OPEN_HUNT',
      serverNow: 999_000,
    });
    expect(exempt.displayStatus).toBe('LIVENESS_EXEMPT');
    expect(exempt.isExpired).toBe(false);
  });

  it('auto-tightens staleWarningAfterSeconds under BALANCED_20S and FINALE_8S', () => {
    expect(resolveEffectiveStaleAfterSeconds({ trackingPreset: 'SPARK_SAVER_60S', staleWarningAfterSeconds: 75 })).toBe(75);
    expect(resolveEffectiveStaleAfterSeconds({ trackingPreset: 'BALANCED_20S', staleWarningAfterSeconds: 75 })).toBe(45);
    expect(resolveEffectiveStaleAfterSeconds({ trackingPreset: 'FINALE_8S', staleWarningAfterSeconds: 75 })).toBe(25);
  });
});

describe('anti-toggle flap protection & recovery', () => {
  it('resumes remaining 40s budget if player flaps GPS inside 60s cooldown and flags 3rd flap', () => {
    // Dropped at t=0 (expires 300s), recovered at t=260s (40s left)
    const recovered = planLivenessRecovery({
      loc: makeLoc({
        gpsHealth: 'PERMISSION_DENIED',
        gpsOffStartedAtMs: 0,
        gpsOffExpiresAtMs: 300_000,
        livenessFlapCount: 2,
      }),
      settings: baseSettings,
      nowMs: 260_000,
    });
    expect(recovered.wasRecovering).toBe(true);
    expect(recovered.lastLivenessRemainingMs).toBe(40_000);
    expect(recovered.livenessFlapCount).toBe(3);
    expect(recovered.shouldEmitFlapAlert).toBe(true);

    // Flaps again 5s later (inside 60s cooldown) -> resumes 40s, NOT fresh 300s!
    const reTriggered = planGpsOffTimer({
      loc: makeLoc({
        gpsHealth: 'OK',
        gpsOffExpiresAtMs: null,
        lastLivenessRecoveredAtMs: 260_000,
        lastLivenessRemainingMs: 40_000,
      }),
      timeoutSeconds: 300,
      reentryCooldownSeconds: 60,
      nowMs: 265_000,
    });
    expect(reTriggered.resumedFromFlap).toBe(true);
    expect(reTriggered.gpsOffExpiresAtMs).toBe(305_000);
  });

  it('never extends an already-active GPS_OFF deadline', () => {
    const res = planGpsOffTimer({
      loc: makeLoc({ gpsOffStartedAtMs: 1_000, gpsOffExpiresAtMs: 301_000 }),
      timeoutSeconds: 300,
      reentryCooldownSeconds: 60,
      nowMs: 150_000,
    });
    expect(res.gpsOffExpiresAtMs).toBe(301_000);
  });
});

describe('loop bridge, heartbeat invariants & cast anonymity', () => {
  it('recognizes all 3 timeout elimination methods and bridges loop cleanly', () => {
    for (const m of ['GPS_OFF_TIMEOUT', 'OFFLINE_TIMEOUT', 'APP_CLOSED_TIMEOUT'] as const) {
      expect(isLivenessTimeoutMethod(m)).toBe(true);
      expect(getLivenessTimeoutCopy(m).title.length).toBeGreaterThan(10);
    }
    const bridge = planPlayerRemovalBridge(makePlayer({ hunterId: 'h1', targetId: 't1' }), 4, 'OPEN_HUNT');
    expect(bridge.prevNewTargetId).toBe('t1');
    expect(bridge.nextNewHunterId).toBe('h1');
    expect(bridge.newAliveCount).toBe(3);
  });

  it('excludes replayTrail and lat/lng from LIVENESS_PROJECTION_FIELDS', () => {
    const fields = new Set<string>(LIVENESS_PROJECTION_FIELDS);
    expect(fields.has('lastSeenAtMs')).toBe(true);
    expect(fields.has('gpsHealth')).toBe(true);
    expect(fields.has('gpsOffExpiresAtMs')).toBe(true);
    expect(fields.has('replayTrail')).toBe(false);
    expect(fields.has('lat')).toBe(false);
    expect(fields.has('lng')).toBe(false);
  });

  it('verifies zero sendBeacon usage, heartbeat cannot clear GPS_OFF, and zero extra players_admin writes on healthy pings', () => {
    const hookSrc = readSrc('src/hooks/usePlayerGps.ts').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(hookSrc).not.toContain('sendBeacon');
    expect(hookSrc).toContain('keepalive:');

    const hbSrc = readSrc('src/app/api/play/heartbeat/route.ts');
    expect(hbSrc).toContain("NEVER clears an active `GPS_OFF` timer");
    expect(hbSrc).not.toContain("gpsHealth = 'OK'");

    const locSrc = readSrc('src/app/api/play/location/route.ts');
    expect(locSrc).toContain('if (player.gpsPermissionState !== \'GRANTED\' || needsLivenessAdminSync)');

    const phaseSrc = readSrc('src/app/api/admin/game/phase/route.ts');
    expect(phaseSrc).toContain('freezeAllLivenessTimers(nowMs)');
    expect(phaseSrc).toContain('resumeAllLivenessTimers(nowMs)');
  });

  it('exposes strictly anonymized numeric offlineCount/gpsOffCount in cast feed', () => {
    const gs: GameStatePublic = {
      gameId: 'g1',
      title: 'BLACKOUT',
      subtitle: 'PRAVAH',
      phase: 'OPEN_HUNT',
      previousPhase: null,
      phaseStartedAtMs: 0,
      phaseEndsAtMs: null,
      gameStartedAtMs: 0,
      gameEndedAtMs: null,
      activeWave: null,
      aliveCount: 3,
      totalCheckedIn: 3,
      totalRegistered: 3,
      totalEliminations: 0,
      attributionMode: 'ANONYMIZED',
      showLeaderboardNames: false,
      postGameRevealUnlocked: false,
      announcement: null,
      winnerPlayerId: null,
      winnerDisplayName: null,
      topHunterPlayerIds: [],
      topHunterDisplayNames: [],
      topHunterTags: 0,
      safeZones: [],
      leaderboard: [],
      lastEventSectorId: null,
      lastEventAtMs: null,
      serverTimeMs: 1_000,
      updatedAtMs: 1_000,
    };

    const feed = buildCastFeedPayload({
      gameState: gs,
      players: [
        makePlayer({ playerId: 'p1', livenessState: 'ONLINE_ACTIVE' }),
        makePlayer({ playerId: 'p2', displayName: 'SECRET_NAME', livenessState: 'GPS_OFF' }),
        makePlayer({ playerId: 'p3', displayName: 'SECRET_OFFLINE', livenessState: 'OFFLINE' }),
      ],
      locations: [],
      sectors: [],
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 1_000,
    });
    expect(feed.gpsOffCount).toBe(1);
    expect(feed.offlineCount).toBe(1);
    const json = JSON.stringify(feed);
    expect(json).not.toContain('SECRET_NAME');
    expect(json).not.toContain('SECRET_OFFLINE');
    expect(json).not.toContain('"lat":');
    expect(json).not.toContain('"lng":');
  });
});
