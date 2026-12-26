import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPassesCsv,
  DEFAULT_PASS_CONFIG,
  hashPassToken,
  neutralizeCsvCell,
  planPassRedemption,
} from '@/lib/pass-engine';
import {
  buildFreshReshuffledCycle,
  verifySingleCycle,
} from '@/lib/loop-reshuffle';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import { composePlayerPrivateDoc } from '@/lib/server-game';
import { signDeskSession, verifyDeskToken } from '@/lib/auth';
import type { PassConfig, PlayerAdminDoc, SectorDoc } from '@/types/game';

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

function makePlayer(overrides: Partial<PlayerAdminDoc> = {}): PlayerAdminDoc {
  return {
    playerId: 'p1',
    badgeNumber: 1,
    publicCode: 'BLK-001',
    uid: 'u1',
    displayName: 'Aarav Sharma',
    rollOrRegNo: '23ESKCS001',
    branch: 'CSE',
    year: '3rd',
    joinCode: 'ABC123',
    status: 'ALIVE',
    rulesAcceptedAtMs: 1_000,
    qrToken: 'tag-tok-1',
    backupCode: '1234',
    backupCodeHash: 'hash-1',
    passToken: 'aabbccddeeff00112233445566778899',
    passTokenHash: hashPassToken('aabbccddeeff00112233445566778899'),
    passVersion: 1,
    revokedPassTokenHashes: [],
    refreshmentRedemption: null,
    jammingRedemption: null,
    passDuplicateAttemptsCount: 0,
    targetId: 'p2',
    hunterId: 'p3',
    tagsCount: 4,
    totalDistanceMeters: 1250,
    wavesSurvivedCount: 3,
    badgeStrikes: 1,
    lastTagAtMs: 5_000,
    lastSectorId: 'main-ground',
    lastCheckInWaveNumber: 3,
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

const openPassConfig: PassConfig = {
  ...DEFAULT_PASS_CONFIG,
  passRedemptionOpen: true,
  refreshmentOpen: true,
  jammingOpen: true,
};

describe('MY PASS QR token separation & redemption engine', () => {
  it('strictly separates BLK:PASS: from BLK:TAG:, BLK:CLAIM:, and BLK:CHK:', () => {
    expect(parseQrPayload('BLK:PASS:deadbeef').kind).toBe('PASS');
    expect(describeWrongQrError('PASS', parseQrPayload('BLK:TAG:xyz').kind)).toContain('MY PASS');
    expect(describeWrongQrError('PASS', parseQrPayload('BLK:CLAIM:ABC123').kind)).toContain('MY PASS');
    expect(describeWrongQrError('PASS', parseQrPayload('BLK:CHK:chk1').kind)).toContain('MY PASS');
  });

  it('supports SEPARATE_BENEFITS and blocks duplicate scans with 409', () => {
    const p = makePlayer();
    const firstFood = planPassRedemption({
      player: p,
      requestedBenefit: 'REFRESHMENT',
      passConfig: openPassConfig,
      actorId: 'desk1',
      actorRole: 'DESK',
      deskLabel: 'Foyer 1',
      method: 'QR',
      nowMs: 100_000,
    });
    expect(firstFood.ok).toBe(true);
    if (!firstFood.ok) return;

    const updated = { ...p, refreshmentRedemption: firstFood.refreshmentSlot };

    const secondFood = planPassRedemption({
      player: updated,
      requestedBenefit: 'REFRESHMENT',
      passConfig: openPassConfig,
      actorId: 'desk2',
      actorRole: 'DESK',
      deskLabel: 'Foyer 2',
      method: 'QR',
      nowMs: 120_000,
    });
    expect(secondFood.ok).toBe(false);
    if (!secondFood.ok) {
      expect(secondFood.httpStatus).toBe(409);
      expect(secondFood.code).toBe('ALREADY_REDEEMED');
      expect(secondFood.existingRedemption?.deskLabel).toBe('Foyer 1');
    }

    const jamming = planPassRedemption({
      player: updated,
      requestedBenefit: 'JAMMING',
      passConfig: openPassConfig,
      actorId: 'door1',
      actorRole: 'MARSHAL',
      deskLabel: 'Door A',
      method: 'QR',
      nowMs: 130_000,
    });
    expect(jamming.ok).toBe(true);
  });

  it('supports COMBINED_SINGLE_SCAN marking both slots and blocking second scan', () => {
    const cfg: PassConfig = { ...openPassConfig, passRedemptionMode: 'COMBINED_SINGLE_SCAN' };
    const p = makePlayer();
    const first = planPassRedemption({
      player: p,
      requestedBenefit: 'REFRESHMENT',
      passConfig: cfg,
      actorId: 'd1',
      actorRole: 'DESK',
      deskLabel: 'Main Desk',
      method: 'QR',
      nowMs: 200_000,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.benefitRecorded).toBe('COMBINED');
    expect(first.updateRefreshment).toBe(true);
    expect(first.updateJamming).toBe(true);

    const dup = planPassRedemption({
      player: {
        ...p,
        refreshmentRedemption: first.refreshmentSlot,
        jammingRedemption: first.jammingSlot,
      },
      requestedBenefit: 'JAMMING',
      passConfig: cfg,
      actorId: 'd2',
      actorRole: 'DESK',
      deskLabel: 'Door',
      method: 'QR',
      nowMs: 205_000,
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.httpStatus).toBe(409);
  });

  it('enforces eligibility: ALIVE/ELIMINATED succeed; DISQUALIFIED blocked unless allowed', () => {
    for (const status of ['ALIVE', 'ELIMINATED'] as const) {
      const res = planPassRedemption({
        player: makePlayer({ status }),
        requestedBenefit: 'REFRESHMENT',
        passConfig: openPassConfig,
        actorId: 'd1',
        actorRole: 'DESK',
        deskLabel: 'Foyer',
        method: 'QR',
        nowMs: 1000,
      });
      expect(res.ok).toBe(true);
    }

    const dq = planPassRedemption({
      player: makePlayer({ status: 'DISQUALIFIED' }),
      requestedBenefit: 'REFRESHMENT',
      passConfig: openPassConfig,
      actorId: 'd1',
      actorRole: 'DESK',
      deskLabel: 'Foyer',
      method: 'QR',
      nowMs: 1000,
    });
    expect(dq.ok).toBe(false);
    if (!dq.ok) expect(dq.httpStatus).toBe(403);
  });

  it('uses indexed passTokenHash lookup, denies direct pass_redemptions reads, and keeps DESK isolated', () => {
    const scanSrc = readSrc('src/app/api/passes/scan/route.ts');
    expect(scanSrc).toContain(".where('passTokenHash', '==', scannedHash)");
    expect(scanSrc).toContain(".limit(1)");
    expect(scanSrc).toContain("where('revokedPassTokenHashes', 'array-contains', scannedHash)");

    const rules = readSrc('firestore.rules');
    expect(rules).toContain('match /pass_redemptions/{redemptionId}');
    expect(rules).toContain('allow read, write: if false;');

    const token = signDeskSession();
    expect(verifyDeskToken(token)?.role).toBe('DESK');
    expect(verifyDeskToken(`${token}x`)).toBeNull();
  });

  it('keeps passToken strictly out of print bibs, display, cast feed, and dossier', () => {
    const printBadges = readSrc('src/components/PrintableBadges.tsx').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const displaySrc = readSrc('src/app/display/page.tsx');
    const casterSrc = readSrc('src/lib/caster-engine.ts');
    const exportSrc = readSrc('src/app/api/admin/badges/export/route.ts');
    const scannerSrc = readSrc('src/app/marshal/passes/page.tsx').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    for (const s of [printBadges, displaySrc, casterSrc, exportSrc]) {
      expect(s).not.toContain('passToken');
      expect(s).not.toContain('BLK:PASS:');
    }
    expect(scannerSrc).not.toContain('type="file"');
  });

  it('neutralizes CSV formulas cleanly', () => {
    expect(neutralizeCsvCell('=CMD()')).toBe("'=CMD()");
    expect(neutralizeCsvCell('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvCell('-10')).toBe("'-10");
    expect(neutralizeCsvCell('@SUM')).toBe("'@SUM");
    const csv = buildPassesCsv([
      {
        publicCode: 'BLK-001',
        displayName: '=EVIL',
        branch: 'CSE',
        year: '3rd',
        status: 'ALIVE',
        refreshmentClaimed: 'YES',
        refreshmentAt: '12:00',
        refreshmentDesk: 'Foyer',
        jammingEntered: 'NO',
        jammingAt: '',
        jammingDesk: '',
        duplicateAttempts: 0,
      },
    ]);
    expect(csv).toContain("'=EVIL");
  });
});

describe('Round 2 closed Hamiltonian cycle reshuffle & Intermission seal', () => {
  it('builds verified single-cycle reshuffles for N=3, N=16, and N=100 (0 repeats for N>=16)', () => {
    for (const n of [3, 16, 100]) {
      const survivors = Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        previousTargetId: `p${(i + 1) % n}`,
      }));
      const { assignments, repeatEdgesCount } = buildFreshReshuffledCycle(survivors);
      expect(assignments.length).toBe(n);
      expect(verifySingleCycle(assignments).valid).toBe(true);
      if (n >= 16) {
        expect(repeatEdgesCount).toBe(0);
      }
    }
  });

  it('rejects broken cycles (self-loop, disconnected sub-cycles)', () => {
    expect(
      verifySingleCycle([
        { playerId: 'a', targetId: 'a', hunterId: 'a' },
        { playerId: 'b', targetId: 'c', hunterId: 'c' },
        { playerId: 'c', targetId: 'b', hunterId: 'b' },
      ]).valid
    ).toBe(false);

    expect(
      verifySingleCycle([
        { playerId: 'a', targetId: 'b', hunterId: 'b' },
        { playerId: 'b', targetId: 'a', hunterId: 'a' },
        { playerId: 'c', targetId: 'd', hunterId: 'd' },
        { playerId: 'd', targetId: 'c', hunterId: 'c' },
      ]).valid
    ).toBe(false);
  });

  it('masks player target when Round 2 loop is staged during INTERMISSION while preserving stats & pass', () => {
    const p = makePlayer();
    const t = makePlayer({ playerId: 'p2', displayName: 'SECRET_R2_TARGET' });
    const priv = composePlayerPrivateDoc({
      player: p,
      target: t,
      hunterNameForReveal: null,
      sectorMap: new Map<string, SectorDoc>(),
      gameState: {
        phase: 'PAUSED',
        pauseMode: 'INTERMISSION',
        intermissionState: {
          active: true,
          title: 'SAFE HOUSE // INTERMISSION',
          venueLabel: 'Gyanmandir Auditorium',
          actLabel: 'DISCO SET',
          resumeAtMs: null,
          completedRoundNumber: 1,
          nextRoundNumber: 2,
          startedAtMs: 1_000,
          stagedLoopReady: true,
          stagedSurvivorCount: 16,
        },
        passConfig: openPassConfig,
        gameStartedAtMs: 1_000,
        gameEndedAtMs: null,
        attributionMode: 'ANONYMIZED',
        postGameRevealUnlocked: false,
      },
      nowMs: 2_000,
    });
    expect(priv.target?.sealed).toBe(true);
    expect(priv.target?.displayName).not.toContain('SECRET_R2_TARGET');
    expect(priv.tagsCount).toBe(4);
    expect(priv.badgeStrikes).toBe(1);
    expect(priv.pass?.qrPayload).toBe(`BLK:PASS:${p.passToken}`);
  });

  it('enforces pause/survivor preconditions and hidden-tab poll pause in admin passes panel', () => {
    const reshuffleSrc = readSrc('src/app/api/admin/game/reshuffle-loop/route.ts');
    expect(reshuffleSrc).toContain("if (gs.phase !== 'PAUSED')");
    expect(reshuffleSrc).toContain('MUST_PAUSE_BEFORE_RESHUFFLE');
    expect(reshuffleSrc).toContain('if (survivors.length < 3)');
    expect(reshuffleSrc).toContain('TOO_FEW_SURVIVORS');

    const panelSrc = readSrc('src/components/admin/PassesAdminPanel.tsx');
    expect(panelSrc).toContain("document.visibilityState === 'hidden'");
    expect(panelSrc).toContain("addEventListener('visibilitychange'");
  });
});
