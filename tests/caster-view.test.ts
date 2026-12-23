import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCastFeedPayload } from '@/lib/caster-engine';
import { sanitizeCasterBroadcast, PREAPPROVED_SAFE_BANNERS } from '@/lib/caster-sanitizer';
import {
  signCasterSession,
  verifyCasterPin,
  verifyCasterToken,
  verifyMarshalToken,
} from '@/lib/auth';
import type {
  AwardsSummaryDoc,
  GameStatePublic,
  PlayerAdminDoc,
  PlayerLocationDoc,
  SectorDoc,
} from '@/types/game';

function makePlayer(overrides: Partial<PlayerAdminDoc> & { playerId: string }): PlayerAdminDoc {
  const num = Number(overrides.playerId.replace(/\D/g, '')) || 1;
  return {
    badgeNumber: num,
    publicCode: `BLK-${String(num).padStart(3, '0')}`,
    displayName: `Operative ${overrides.playerId}`,
    branch: 'CSE',
    year: '2nd',
    rollOrRegNo: `23ESKCS00${num}`,
    joinCode: `CLM00${num}`,
    qrToken: `secret-qr-${overrides.playerId}`,
    backupCode: `123${num}`,
    backupCodeHash: `hash-${overrides.playerId}`,
    status: 'ALIVE',
    uid: `uid-${overrides.playerId}`,
    targetId: null,
    hunterId: null,
    tagsCount: 0,
    lastTagAtMs: null,
    checkedInAtMs: 1000,
    rulesAcceptedAtMs: 1000,
    lastSectorId: 'sec-main',
    lastCheckInWaveNumber: 0,
    isPingExposed: false,
    exposedAtMs: null,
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
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

function makeLoc(
  playerId: string,
  lat: number,
  lng: number,
  accuracyMeters = 8
): PlayerLocationDoc {
  return {
    playerId,
    lat,
    lng,
    accuracyMeters,
    headingDeg: null,
    speedMps: null,
    clientTimestampMs: 500_000,
    serverUpdatedAtMs: 500_000,
    insideZoneIds: [],
    insideSafeZoneIds: [],
    consecutiveRedZoneHits: 0,
    firstEnteredRedZoneAtMs: null,
    consecutiveSafeHits: 0,
    lastAccuracyAccepted: true,
    lastDistanceJumpMeters: 0,
    lastSpeedMps: 0,
    gpsStatus: 'OK',
    isDemo: false,
  };
}

const BASE_SECTORS: SectorDoc[] = [
  {
    id: 'sec-main',
    name: 'Main Ground Hub',
    shortCode: 'MGH',
    order: 1,
    isCentralHub: true,
    status: 'ACTIVE',
    description: 'Central quad',
    mapGrid: { x: 50, y: 50, w: 100, h: 100 },
  },
  {
    id: 'sec-canteen',
    name: 'Canteen Outskirts',
    shortCode: 'CNT',
    order: 2,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'East plaza',
    mapGrid: { x: 180, y: 50, w: 100, h: 100 },
  },
];

function makeGameState(overrides: Partial<GameStatePublic> = {}): GameStatePublic {
  return {
    gameId: 'current',
    title: 'BLACKOUT',
    subtitle: 'PRAVAH 2027 • SKIT JAIPUR',
    phase: 'OPEN_HUNT',
    previousPhase: null,
    phaseStartedAtMs: 100_000,
    phaseEndsAtMs: 900_000,
    gameStartedAtMs: 100_000,
    gameEndedAtMs: null,
    serverTimeMs: 500_000,
    attributionMode: 'ANONYMIZED',
    showLeaderboardNames: false,
    postGameRevealUnlocked: false,
    totalRegistered: 10,
    totalCheckedIn: 10,
    aliveCount: 4,
    totalEliminations: 2,
    activeWave: null,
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
    updatedAtMs: 500_000,
    ...overrides,
  };
}

describe('Spoiler-Safe MC / Caster View (/admin/cast)', () => {
  it('1. redacts all sensitive coordinate, target, and secret keys from the wire payload', () => {
    const players = [
      makePlayer({ playerId: 'p1', targetId: 'p2', hunterId: 'p3', tagsCount: 3 }),
      makePlayer({ playerId: 'p2', targetId: 'p3', hunterId: 'p1' }),
      makePlayer({ playerId: 'p3', targetId: 'p1', hunterId: 'p2' }),
    ];
    const locs = [
      makeLoc('p1', 26.821, 75.864),
      makeLoc('p2', 26.82105, 75.864), // ~5.5m apart
      makeLoc('p3', 26.822, 75.865),
    ];
    const feed = buildCastFeedPayload({
      gameState: makeGameState({
        activeWave: {
          waveId: 'w1',
          waveNumber: 1,
          status: 'ACTIVE',
          startedAtMs: 490_000,
          endsAtMs: 600_000,
          instructions: 'Live wave',
          requireRotatingCode: false,
          checkedInCount: 0,
          totalActiveAtStart: 3,
          exposedCount: 0,
        },
      }),
      players,
      locations: locs,
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });

    const json = JSON.stringify(feed);
    for (const forbidden of [
      '"lat"',
      '"lng"',
      '"accuracyMeters"',
      '"targetId"',
      '"hunterId"',
      '"qrToken"',
      '"backupCode"',
      '"claimCode"',
      '"rollOrRegNo"',
      '"playerId"',
      'secret-qr-',
      '23ESKCS00',
    ]) {
      expect(json.includes(forbidden)).toBe(false);
    }
  });

  it('2. suppresses proximity cues during dark phases by default', () => {
    const players = [
      makePlayer({ playerId: 'p1', targetId: 'p2' }),
      makePlayer({ playerId: 'p2', targetId: 'p1' }),
    ];
    const locs = [makeLoc('p1', 26.821, 75.864), makeLoc('p2', 26.82105, 75.864)];
    const feed = buildCastFeedPayload({
      gameState: makeGameState({ phase: 'OPEN_HUNT', activeWave: null }),
      players,
      locations: locs,
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });

    expect(feed.proximitySummary.suppressedReason).toBe('DARK_PHASE');
    expect(feed.proximitySummary.closestBand).toBeNull();
    expect(feed.proximitySummary.activeHotPairsCount).toBe(0);
    expect(feed.cues.some((c) => c.category === 'PROXIMITY')).toBe(false);
  });

  it('3. quantizes distances into coarse bands (<15m, 15-30m, 30-60m) during active waves', () => {
    const activeWave = {
      waveId: 'w1',
      waveNumber: 1,
      status: 'ACTIVE' as const,
      startedAtMs: 490_000,
      endsAtMs: 600_000,
      instructions: '',
      requireRotatingCode: false,
      checkedInCount: 0,
      totalActiveAtStart: 2,
      exposedCount: 0,
    };
    const players = [
      makePlayer({ playerId: 'p1', targetId: 'p2' }),
      makePlayer({ playerId: 'p2', targetId: 'p1' }),
    ];

    // ~6m -> <15m
    const f1 = buildCastFeedPayload({
      gameState: makeGameState({ activeWave }),
      players,
      locations: [makeLoc('p1', 26.821, 75.864), makeLoc('p2', 26.821055, 75.864)],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    expect(f1.proximitySummary.closestBand).toBe('<15m');

    // ~22m -> 15-30m
    const f2 = buildCastFeedPayload({
      gameState: makeGameState({ activeWave }),
      players,
      locations: [makeLoc('p1', 26.821, 75.864), makeLoc('p2', 26.8212, 75.864)],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    expect(f2.proximitySummary.closestBand).toBe('15-30m');

    // ~45m -> 30-60m
    const f3 = buildCastFeedPayload({
      gameState: makeGameState({ activeWave }),
      players,
      locations: [makeLoc('p1', 26.821, 75.864), makeLoc('p2', 26.8214, 75.864)],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    expect(f3.proximitySummary.closestBand).toBe('30-60m');
  });

  it('4. suppresses sector name in proximity cues when crowd guard (< 3) is not met', () => {
    const activeWave = {
      waveId: 'w1',
      waveNumber: 1,
      status: 'ACTIVE' as const,
      startedAtMs: 490_000,
      endsAtMs: 600_000,
      instructions: '',
      requireRotatingCode: false,
      checkedInCount: 0,
      totalActiveAtStart: 2,
      exposedCount: 0,
    };
    const twoPlayers = [
      makePlayer({ playerId: 'p1', targetId: 'p2', lastSectorId: 'sec-canteen' }),
      makePlayer({ playerId: 'p2', targetId: 'p1', lastSectorId: 'sec-canteen' }),
    ];
    const twoLocs = [makeLoc('p1', 26.821, 75.864), makeLoc('p2', 26.82105, 75.864)];

    const suppressed = buildCastFeedPayload({
      gameState: makeGameState({ activeWave }),
      players: twoPlayers,
      locations: twoLocs,
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    const pCue1 = suppressed.cues.find((c) => c.category === 'PROXIMITY');
    expect(pCue1?.sectorLabel).toBeUndefined();
    expect(pCue1?.readAloudScript).not.toContain('Canteen Outskirts');

    const threePlayers = [
      ...twoPlayers,
      makePlayer({ playerId: 'p3', targetId: 'p1', lastSectorId: 'sec-canteen' }),
    ];
    const allowed = buildCastFeedPayload({
      gameState: makeGameState({ activeWave }),
      players: threePlayers,
      locations: [...twoLocs, makeLoc('p3', 26.8212, 75.8642)],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    const pCue2 = allowed.cues.find((c) => c.category === 'PROXIMITY');
    expect(pCue2?.sectorLabel).toBe('Canteen Outskirts');
  });

  it('5. masks sector heat bar counts < 2 and marks >= 4 as hot', () => {
    const players = [
      makePlayer({ playerId: 'p1', lastSectorId: 'sec-main' }),
      makePlayer({ playerId: 'p2', lastSectorId: 'sec-main' }),
      makePlayer({ playerId: 'p3', lastSectorId: 'sec-main' }),
      makePlayer({ playerId: 'p4', lastSectorId: 'sec-main' }),
      makePlayer({ playerId: 'p5', lastSectorId: 'sec-canteen' }),
    ];
    const feed = buildCastFeedPayload({
      gameState: makeGameState(),
      players,
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    const main = feed.sectorHeat.find((s) => s.sectorId === 'sec-main');
    const canteen = feed.sectorHeat.find((s) => s.sectorId === 'sec-canteen');
    expect(main?.countDisplay).toBe('4');
    expect(main?.isHot).toBe(true);
    expect(canteen?.countDisplay).toBe('< 2');
    expect(canteen?.isHot).toBe(false);
  });

  it('6. keeps active streak leader anonymized unless castAllowNamedStreaks is enabled', () => {
    const players = [
      makePlayer({ playerId: 'p1', displayName: 'Aarav Sharma', tagsCount: 3 }),
      makePlayer({ playerId: 'p2', displayName: 'Diya Patel', tagsCount: 1 }),
    ];
    const anon = buildCastFeedPayload({
      gameState: makeGameState(),
      players,
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    const sAnon = anon.cues.find((c) => c.category === 'STREAK');
    expect(sAnon?.readAloudScript).toContain('An unnamed operative');
    expect(sAnon?.readAloudScript).not.toContain('Aarav Sharma');

    const named = buildCastFeedPayload({
      gameState: makeGameState({
        casterConfig: {
          allowDarkPhaseProximityCues: false,
          minPlayersInSectorForCallout: 3,
          castAllowNamedStreaks: true,
          castCueCooldownSeconds: 60,
          castRefreshIntervalSec: 10,
          casterCanTriggerDisplayBanners: true,
          casterCanTriggerWaves: false,
          casterHinglishFlavor: false,
        },
      }),
      players,
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      isAdmin: false,
      nowMs: 500_000,
    });
    const sNamed = named.cues.find((c) => c.category === 'STREAK');
    expect(sNamed?.readAloudScript).toContain('Aarav Sharma');
  });

  it('7. sanitizeCasterBroadcast blocks spoilers mid-game and unlocks names post-game', () => {
    for (const preset of PREAPPROVED_SAFE_BANNERS) {
      expect(sanitizeCasterBroadcast(preset, 'OPEN_HUNT').allowed).toBe(true);
    }
    expect(sanitizeCasterBroadcast('Watch out BLK-042 is close!', 'OPEN_HUNT').allowed).toBe(false);
    expect(sanitizeCasterBroadcast('Gap is 12.4m right now!', 'OPEN_HUNT').allowed).toBe(false);
    expect(sanitizeCasterBroadcast('Player wearing red shirt run!', 'OPEN_HUNT').allowed).toBe(false);
    expect(sanitizeCasterBroadcast('Check behind the pillar', 'OPEN_HUNT').allowed).toBe(false);
    // Allowed after game ends for Ceremony Mode
    expect(sanitizeCasterBroadcast('Congrats BLK-042 Champion!', 'ENDED').allowed).toBe(true);
  });

  it('8. Caster session cookie is isolated from Marshal tokens and rejects tampering', () => {
    process.env.SESSION_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
    const token = signCasterSession();
    expect(verifyCasterToken(token)?.role).toBe('CASTER');
    expect(verifyCasterToken(`${token}x`)).toBeNull();
    // Cross-role rejection: Caster token must NEVER verify as Marshal token!
    expect(verifyMarshalToken(token)).toBeNull();
  });

  it('9. verifyCasterPin validates SHA-256 CASTER_PIN_HASH in constant time', () => {
    const pin = '847291';
    const prevHash = process.env.CASTER_PIN_HASH;
    const prevPlain = process.env.CASTER_PIN;
    process.env.CASTER_PIN_HASH = crypto.createHash('sha256').update(pin).digest('hex');
    delete process.env.CASTER_PIN;

    expect(verifyCasterPin(pin)).toEqual({ configured: true, valid: true });
    expect(verifyCasterPin('000000')).toEqual({ configured: true, valid: false });

    if (prevHash === undefined) delete process.env.CASTER_PIN_HASH;
    else process.env.CASTER_PIN_HASH = prevHash;
    if (prevPlain === undefined) delete process.env.CASTER_PIN;
    else process.env.CASTER_PIN = prevPlain;
  });

  it('10. honors cooldowns and dismissedIds to avoid spamming the MC deck', () => {
    const players = [
      makePlayer({ playerId: 'p1', tagsCount: 3 }),
      makePlayer({ playerId: 'p2', tagsCount: 0 }),
    ];
    const feed = buildCastFeedPayload({
      gameState: makeGameState(),
      players,
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: null,
      cooldowns: { 'streak-3': 600_000 },
      dismissedIds: ['reminder-back-qr'],
      isAdmin: false,
      nowMs: 500_000,
    });
    expect(feed.cues.some((c) => c.category === 'STREAK')).toBe(false);
    expect(feed.cues.some((c) => c.id === 'reminder-back-qr')).toBe(false);
  });

  it('11. emits Ceremony slides strictly when phase is ENDED and awardsSummary exists', () => {
    const emptyAward = (
      awardId: AwardsSummaryDoc['awards']['CHAMPION']['awardId'],
      title: string
    ) => ({
      awardId,
      title,
      subtitle: 'Pravah 2027 Award',
      accentHex: '#F4F4F5',
      winnerPlayerId: 'p1',
      winnerPublicCode: 'BLK-001',
      winnerDisplayName: 'Aarav Sharma',
      winnerBranchYear: 'CSE • 3rd',
      metricValueFormatted: '5',
      metricContext: null,
      isManualOverride: false,
    });
    const awards: AwardsSummaryDoc = {
      computedAtMs: 950_000,
      isFinalized: true,
      totalParticipants: 16,
      awards: {
        CHAMPION: emptyAward('CHAMPION', 'THE CHAMPION'),
        TOP_HUNTER: emptyAward('TOP_HUNTER', 'TOP HUNTER'),
        CLOSEST_CALL: emptyAward('CLOSEST_CALL', 'CLOSEST CALL'),
        THE_GHOST: emptyAward('THE_GHOST', 'THE GHOST'),
        MARATHONER: emptyAward('MARATHONER', 'MARATHONER'),
        APEX_STRIKE: emptyAward('APEX_STRIKE', 'APEX STRIKE'),
      },
    };

    const mid = buildCastFeedPayload({
      gameState: makeGameState({ phase: 'OPEN_HUNT' }),
      players: [],
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: awards,
      isAdmin: false,
      nowMs: 500_000,
    });
    expect(mid.ceremonySlides).toBeUndefined();

    const ended = buildCastFeedPayload({
      gameState: makeGameState({ phase: 'ENDED' }),
      players: [],
      locations: [],
      sectors: BASE_SECTORS,
      recentEvents: [],
      awardsSummary: awards,
      isAdmin: false,
      nowMs: 950_000,
    });
    expect(ended.ceremonySlides?.length).toBeGreaterThan(0);
  });

  it('12. enforces firestore.rules lockdown, zero external audio assets, and isolated cast UI', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toMatch(/match\s+\/cast_state\/\{docId\}\s*\{[\s\S]*allow read, write: if false;/);

    const audioSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/caster-audio.ts'), 'utf8');
    expect(audioSrc).not.toMatch(/https?:\/\/.*\.(mp3|wav|ogg)/i);

    const castPage = fs.readFileSync(path.join(process.cwd(), 'src/app/admin/cast/page.tsx'), 'utf8');
    expect(castPage).not.toContain('player_locations');
    expect(castPage).not.toContain('/api/admin/locations');
    expect(castPage).not.toContain('/api/admin/players');
    expect(castPage).not.toContain('/api/admin/compliance');
  });
});
