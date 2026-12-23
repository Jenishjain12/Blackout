import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCeremonySlides,
  buildSanitizedDossier,
  computeMicroAwards,
  computeValidatedDistanceDelta,
  computeWaveGhostStep,
  qualifiesForApexStrike,
} from '@/lib/awards';
import { generateDeterministicBarcodeBars } from '@/lib/dossier-card';
import type { GameStatePublic, PlayerAdminDoc } from '@/types/game';

function makePlayer(overrides: Partial<PlayerAdminDoc> & { playerId: string; badgeNumber: number }): PlayerAdminDoc {
  return {
    playerId: overrides.playerId,
    badgeNumber: overrides.badgeNumber,
    publicCode: overrides.publicCode ?? `BLK-${String(overrides.badgeNumber).padStart(3, '0')}`,
    uid: overrides.uid ?? null,
    displayName: overrides.displayName ?? `Player ${overrides.badgeNumber}`,
    rollOrRegNo: overrides.rollOrRegNo ?? 'REG-SECRET-001',
    branch: overrides.branch ?? 'CSE',
    year: overrides.year ?? '3rd',
    joinCode: overrides.joinCode ?? 'SECRET',
    status: overrides.status ?? 'ALIVE',
    rulesAcceptedAtMs: 1000,
    qrToken: 'qr-secret-token',
    backupCode: '9999',
    backupCodeHash: 'hash',
    targetId: overrides.targetId ?? null,
    hunterId: overrides.hunterId ?? null,
    tagsCount: overrides.tagsCount ?? 0,
    lastTagAtMs: overrides.lastTagAtMs ?? null,
    lastSectorId: null,
    lastCheckInWaveNumber: 0,
    isPingExposed: false,
    exposedAtMs: null,
    checkedInAtMs: 1000,
    eliminatedAtMs: overrides.eliminatedAtMs ?? null,
    eliminatedById: overrides.eliminatedById ?? null,
    eliminatedByName: overrides.eliminatedByName ?? null,
    eliminationMethod: overrides.eliminationMethod ?? null,
    eliminationSectorId: null,
    eliminationWaveNumber: overrides.eliminationWaveNumber ?? null,
    eliminationEventId: null,
    failedCodeAttempts: 0,
    failedCodeWindowStartMs: 0,
    codeLockoutUntilMs: null,
    totalDistanceMeters: overrides.totalDistanceMeters ?? 0,
    lastAcceptedGeoPoint: overrides.lastAcceptedGeoPoint ?? null,
    gpsSpoofFlagged: overrides.gpsSpoofFlagged ?? false,
    wavesSurvivedCount: overrides.wavesSurvivedCount ?? 0,
    closestHunterApproach: overrides.closestHunterApproach ?? null,
    ghostWaveStreak: overrides.ghostWaveStreak ?? 0,
    maxGhostWaveStreak: overrides.maxGhostWaveStreak ?? 0,
    ghostTotalWaves: overrides.ghostTotalWaves ?? 0,
    fastestWaveTagSeconds: overrides.fastestWaveTagSeconds ?? null,
    fastestWaveTagNumber: overrides.fastestWaveTagNumber ?? null,
    ineligibleForTopHunter: overrides.ineligibleForTopHunter ?? false,
    excludeFromMicroAwards: overrides.excludeFromMicroAwards ?? false,
    isDemo: false,
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };
}

describe('9:16 Dossier Story Card & Automated Micro-Awards', () => {
  it('1. validates outdoor distance delta clamping (filters jitter, noise, teleports, restricted)', () => {
    const base = { lat: 26.8200, lng: 75.8600, atMs: 1000 };
    // Stationary jitter (~2m)
    expect(
      computeValidatedDistanceDelta({
        phase: 'OPEN_HUNT',
        isRestricted: false,
        isExempt: false,
        accuracyMeters: 8,
        isTeleportSuspicious: false,
        prev: base,
        next: { lat: 26.820018, lng: 75.8600, atMs: 10_000 },
      }).deltaMeters
    ).toBe(0);

    // Noisy indoor accuracy (55m)
    expect(
      computeValidatedDistanceDelta({
        phase: 'OPEN_HUNT',
        isRestricted: false,
        isExempt: false,
        accuracyMeters: 55,
        isTeleportSuspicious: false,
        prev: base,
        next: { lat: 26.8202, lng: 75.8600, atMs: 10_000 },
      }).accepted
    ).toBe(false);

    // Teleport jump (~220m)
    expect(
      computeValidatedDistanceDelta({
        phase: 'OPEN_HUNT',
        isRestricted: false,
        isExempt: false,
        accuracyMeters: 8,
        isTeleportSuspicious: false,
        prev: base,
        next: { lat: 26.8220, lng: 75.8600, atMs: 10_000 },
      }).deltaMeters
    ).toBe(0);

    // Clean ~18m step
    const ok = computeValidatedDistanceDelta({
      phase: 'OPEN_HUNT',
      isRestricted: false,
      isExempt: false,
      accuracyMeters: 8,
      isTeleportSuspicious: false,
      prev: base,
      next: { lat: 26.820162, lng: 75.8600, atMs: 10_000 },
    });
    expect(ok.accepted).toBe(true);
    expect(ok.deltaMeters).toBeGreaterThanOrEqual(17);
    expect(ok.deltaMeters).toBeLessThanOrEqual(19);
  });

  it('2. THE_GHOST increments streak >=25m and resets active streak while preserving max', () => {
    let s = { currentStreak: 0, maxStreak: 0, totalGhostWaves: 0 };
    for (let i = 0; i < 3; i++) {
      const r = computeWaveGhostStep({ ...s, minHunterDistanceMeters: 30, ghostMinDistanceMeters: 25 });
      s = { currentStreak: r.ghostWaveStreak, maxStreak: r.maxGhostWaveStreak, totalGhostWaves: r.ghostTotalWaves };
    }
    expect(s.currentStreak).toBe(3);
    expect(s.maxStreak).toBe(3);

    const drop = computeWaveGhostStep({ ...s, minHunterDistanceMeters: 12, ghostMinDistanceMeters: 25 });
    expect(drop.ghostWaveStreak).toBe(0);
    expect(drop.maxGhostWaveStreak).toBe(3);
  });

  it('3. APEX_STRIKE excludes ADMIN_FORFEIT_TAG and <3s tags; accepts valid QR tag', () => {
    expect(
      qualifiesForApexStrike({
        method: 'ADMIN_FORFEIT_TAG',
        waveStartedAtMs: 1000,
        waveEndsAtMs: 60_000,
        tagAtMs: 10_000,
      }).qualifies
    ).toBe(false);

    expect(
      qualifiesForApexStrike({
        method: 'QR',
        waveStartedAtMs: 1000,
        waveEndsAtMs: 60_000,
        tagAtMs: 2500,
      }).qualifies
    ).toBe(false);

    const good = qualifiesForApexStrike({
      method: 'QR',
      waveStartedAtMs: 1000,
      waveEndsAtMs: 60_000,
      tagAtMs: 12_500,
    });
    expect(good.qualifies).toBe(true);
    expect(good.elapsedSeconds).toBe(11.5);
  });

  it('4. excludes gpsSpoofFlagged and ineligibleForTopHunter cleanly, promoting runner-up', () => {
    const players = [
      makePlayer({ playerId: 'p1', badgeNumber: 1, totalDistanceMeters: 9999, gpsSpoofFlagged: true }),
      makePlayer({ playerId: 'p2', badgeNumber: 2, totalDistanceMeters: 3200, maxGhostWaveStreak: 4 }),
      makePlayer({ playerId: 'p3', badgeNumber: 3, tagsCount: 6, ineligibleForTopHunter: true, fastestWaveTagSeconds: 4.5 }),
      makePlayer({ playerId: 'p4', badgeNumber: 4, tagsCount: 4, fastestWaveTagSeconds: 12.1 }),
      makePlayer({
        playerId: 'p5',
        badgeNumber: 5,
        closestHunterApproach: { meters: 3.4, waveNumber: 2, hunterId: 'p4', sectorName: 'OAT', atMs: 5000 },
      }),
    ];
    const summary = computeMicroAwards({ players, minMarathonMeters: 200 });
    expect(summary.awards.MARATHONER.winnerPlayerId).toBe('p2');
    expect(summary.awards.TOP_HUNTER.winnerPlayerId).toBe('p4');
    expect(summary.awards.APEX_STRIKE.winnerPlayerId).toBe('p4');
    expect(summary.awards.CLOSEST_CALL.winnerPlayerId).toBe('p5');
    expect(summary.awards.THE_GHOST.winnerPlayerId).toBe('p2');

    // Ceremony slide order: APEX_STRIKE -> ... -> CHAMPION
    const slides = buildCeremonySlides(summary);
    expect(slides).toHaveLength(6);
    expect(slides[0].awardId).toBe('APEX_STRIKE');
    expect(slides[5].awardId).toBe('CHAMPION');
  });

  it('5. sanitized dossier payload omits ALL secret fields (hunterId, qrToken, backupCode, joinCode, lat, lng, rollOrRegNo)', () => {
    const p = makePlayer({
      playerId: 'p5',
      badgeNumber: 5,
      status: 'ELIMINATED',
      eliminatedAtMs: 60_000,
      eliminatedById: 'p4',
      eliminatedByName: 'Secret Hunter',
      closestHunterApproach: { meters: 4.2, waveNumber: 3, hunterId: 'p4', sectorName: 'OAT', atMs: 5000 },
    });
    const gs = {
      phase: 'OPEN_HUNT',
      attributionMode: 'ANONYMIZED',
      postGameRevealUnlocked: false,
      gameStartedAtMs: 1000,
      storyHandleText: '',
      storyEventLabel: 'PRAVAH 2027 • SKIT JAIPUR',
    } as GameStatePublic;
    const dossier = buildSanitizedDossier({
      player: p,
      allPlayers: [p],
      gameState: gs,
      awardsSummary: null,
    });
    const json = JSON.stringify(dossier);
    expect(json).not.toContain('hunterId');
    expect(json).not.toContain('qr-secret-token');
    expect(json).not.toContain('9999');
    expect(json).not.toContain('SECRET');
    expect(json).not.toContain('REG-SECRET-001');
    expect(json).not.toContain('Secret Hunter'); // Anonymized before ENDED!
  });

  it('6. deterministic barcode generator returns identical bars for same code & distinct for different codes', () => {
    const a1 = generateDeterministicBarcodeBars('BLK-042');
    const a2 = generateDeterministicBarcodeBars('BLK-042');
    const b = generateDeterministicBarcodeBars('BLK-099');
    expect(a1).toEqual(a2);
    expect(a1).not.toEqual(b);
  });

  it('7. firestore.rules denies direct client reads/writes on awards_summary', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toMatch(/match \/awards_summary\/\{docId\}\s*\{\s*allow read, write: if false;/);
  });

  it('8. dossier-card.ts has zero ctx.filter blurs and zero external image fetches', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/dossier-card.ts'), 'utf8');
    expect(src).not.toMatch(/ctx\.filter\s*=/);
    expect(src).not.toContain('new Image(');
    expect(src).not.toContain('fetch(');
  });
});
