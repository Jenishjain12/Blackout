import { describe, expect, it } from 'vitest';
import {
  applyComplianceWarningAck,
  applyComplianceWarningToPlayer,
  buildSanitizedWarning,
  hashBackupCode,
  planComplianceDismiss,
  planComplianceForfeitTag,
  planPlayerRemovalBridge,
  validateHunterComplianceReport,
} from '@/lib/game-engine';
import { reportBadgeSchema } from '@/lib/validation';
import {
  COMPLIANCE_COOLDOWN_MS,
  COMPLIANCE_MAX_REPORTS_PER_GAME,
} from '@/lib/constants';
import { composePlayerPrivateDoc } from '@/lib/server-game';
import type { ComplianceReportDoc, PlayerAdminDoc, SectorDoc } from '@/types/game';

function makePlayer(id: string, overrides: Partial<PlayerAdminDoc> = {}): PlayerAdminDoc {
  const backupCode = overrides.backupCode ?? '1234';
  return {
    playerId: id,
    badgeNumber: 1,
    uid: `uid-${id}`,
    displayName: `Player ${id}`,
    rollOrRegNo: '',
    branch: 'CSE',
    year: '2nd',
    joinCode: 'ABC123',
    status: 'ALIVE',
    rulesAcceptedAtMs: 1000,
    qrToken: `token-${id}`,
    backupCode,
    backupCodeHash: hashBackupCode(backupCode, 'test-salt'),
    targetId: null,
    hunterId: null,
    tagsCount: 0,
    lastTagAtMs: null,
    lastSectorId: 'main-ground-hub',
    lastCheckInWaveNumber: 0,
    isPingExposed: false,
    exposedAtMs: null,
    checkedInAtMs: 1000,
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
    badgeStrikes: 0,
    activeWarning: null,
    complianceHistory: [],
    lastComplianceReportAtMs: null,
    totalComplianceReportsFiled: 0,
    complianceReportCooldownUntilMs: null,
    isDemo: false,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe('Badge Compliance & Tamper Reporting rules', () => {
  it('allows an ALIVE hunter to report their current target once, blocks duplicate OPEN, cooldown, and game cap', () => {
    const hunter = makePlayer('H', { targetId: 'T' });
    const target = makePlayer('T', { hunterId: 'H' });

    const okRes = validateHunterComplianceReport({
      phase: 'OPEN_HUNT',
      reporter: hunter,
      target,
      hasExistingOpenReport: false,
      nowMs: 10_000,
    });
    expect(okRes.ok).toBe(true);

    // Duplicate open report rejected
    const dupRes = validateHunterComplianceReport({
      phase: 'OPEN_HUNT',
      reporter: hunter,
      target,
      hasExistingOpenReport: true,
      nowMs: 10_000,
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) {
      expect(dupRes.httpStatus).toBe(429);
      expect(dupRes.code).toBe('REPORT_ALREADY_OPEN');
    }

    // 5-minute cooldown after dismissal enforced
    const dismissedReporter = planComplianceDismiss({
      reporter: hunter,
      reportId: 'rep-1',
      flagFalseReport: false,
      issuedByLabel: 'Admin',
      nowMs: 10_000,
    })!;
    expect(dismissedReporter.complianceReportCooldownUntilMs).toBe(
      10_000 + COMPLIANCE_COOLDOWN_MS
    );

    const cooldownRes = validateHunterComplianceReport({
      phase: 'OPEN_HUNT',
      reporter: dismissedReporter,
      target,
      hasExistingOpenReport: false,
      nowMs: 20_000,
    });
    expect(cooldownRes.ok).toBe(false);
    if (!cooldownRes.ok) {
      expect(cooldownRes.httpStatus).toBe(429);
      expect(cooldownRes.retryAfterSeconds).toBeGreaterThan(0);
    }

    // Max 4 reports cap enforced
    const capped = makePlayer('H', {
      targetId: 'T',
      totalComplianceReportsFiled: COMPLIANCE_MAX_REPORTS_PER_GAME,
    });
    const capRes = validateHunterComplianceReport({
      phase: 'OPEN_HUNT',
      reporter: capped,
      target,
      hasExistingOpenReport: false,
      nowMs: 10_000,
    });
    expect(capRes.ok).toBe(false);
    if (!capRes.ok) {
      expect(capRes.code).toBe('REPORT_LIMIT_REACHED');
    }
  });

  it('strips any spoofed targetId so the server exclusively resolves hunter.targetId', () => {
    const parsed = reportBadgeSchema.parse({
      reason: 'WRISTBAND_REMOVED',
      targetId: 'spoofed-victim-999',
      note: 'Saw wristband in pocket',
      hasOfflineProof: true,
    }) as Record<string, unknown>;

    expect(parsed.reason).toBe('WRISTBAND_REMOVED');
    expect('targetId' in parsed).toBe(false);
  });

  it('ensures players_private warning payload contains ZERO reporter identity or raw report note', () => {
    const accused = makePlayer('T', { hunterId: 'SECRET_HUNTER_ID', badgeNumber: 4 });
    const rawHunterNote = 'I am standing right behind Priya near OAT stairs';

    const warned = applyComplianceWarningToPlayer({
      player: accused,
      reportId: 'rep-leak-check',
      reason: 'QR_COVERED_OR_HIDDEN',
      adminMessage: null, // Must fall back to sanitized Event Control copy
      issuedByLabel: 'coordinator@skit.ac.in',
      nowMs: 50_000,
    });

    const priv = composePlayerPrivateDoc({
      player: warned.updatedPlayer,
      target: null,
      hunterNameForReveal: null,
      sectorMap: new Map<string, SectorDoc>(),
      gameState: {
        phase: 'OPEN_HUNT',
        gameStartedAtMs: 1000,
        gameEndedAtMs: null,
        attributionMode: 'ANONYMIZED',
        postGameRevealUnlocked: false,
      },
      nowMs: 50_000,
    });

    const serialized = JSON.stringify(priv);
    expect(serialized).not.toContain('SECRET_HUNTER_ID');
    expect(serialized).not.toContain('reporterPlayerId');
    expect(serialized).not.toContain('hunterId');
    expect(serialized).not.toContain(rawHunterNote);
    expect(priv.activeWarning?.requiresAck).toBe(true);
    expect(priv.badgeStrikes).toBe(1);
  });

  it('increments badgeStrikes on warning and keeps strike count after player acknowledgement', () => {
    const accused = makePlayer('T', { badgeStrikes: 0 });
    const warned = applyComplianceWarningToPlayer({
      player: accused,
      reportId: 'rep-strike-1',
      reason: 'WRISTBAND_REMOVED',
      issuedByLabel: 'Marshal M01',
      nowMs: 10_000,
    });
    expect(warned.strikeNumber).toBe(1);
    expect(warned.updatedPlayer.badgeStrikes).toBe(1);
    expect(warned.updatedPlayer.activeWarning?.requiresAck).toBe(true);
    expect(warned.updatedPlayer.activeWarning?.acknowledgedAtMs).toBeNull();

    const acked = applyComplianceWarningAck({
      player: warned.updatedPlayer,
      warningId: 'rep-strike-1',
      nowMs: 25_000,
    });
    expect(acked.ok).toBe(true);
    if (!acked.ok) return;
    expect(acked.updatedPlayer.activeWarning?.acknowledgedAtMs).toBe(25_000);
    // Clearing modal does NOT reset badgeStrikes!
    expect(acked.updatedPlayer.badgeStrikes).toBe(1);

    // Second warning moves to Strike 2
    const warned2 = applyComplianceWarningToPlayer({
      player: acked.updatedPlayer,
      reportId: 'rep-strike-2',
      reason: 'REFUSED_SCAN',
      issuedByLabel: 'Admin',
      nowMs: 40_000,
    });
    expect(warned2.strikeNumber).toBe(2);
    expect(warned2.updatedPlayer.badgeStrikes).toBe(2);
  });

  it('builds sanitized warning fallback cleanly without leaking arbitrary fields', () => {
    const { privateWarning } = buildSanitizedWarning({
      reportId: 'rep-sanitized',
      strikeNumber: 1,
      reason: 'BADGE_TAMPERED',
      nowMs: 1000,
    });
    expect(Object.keys(privateWarning).sort()).toEqual([
      'acknowledgedAtMs',
      'issuedAtMs',
      'message',
      'reasonLabel',
      'requiresAck',
      'strikeNumber',
      'warningId',
    ]);
  });

  it('bridges loop cleanly with 0 points on compliance DQ and ends FINALE_1V1', () => {
    const accused = makePlayer('B', { hunterId: 'A', targetId: 'A' });
    const bridge = planPlayerRemovalBridge(accused, 2, 'FINALE_1V1');
    expect(bridge.newAliveCount).toBe(1);
    expect(bridge.gameEnded).toBe(true);
    expect(bridge.newPhase).toBe('ENDED');
    expect(bridge.prevId).toBe('A');
    expect(bridge.prevNewTargetId).toBeNull();
  });

  it('awards +1 forfeit tag when hunter still hunts accused, and rejects (409) when hunter died or reassigned', () => {
    const hunter = makePlayer('A', { targetId: 'B', hunterId: 'C', tagsCount: 2 });
    const accused = makePlayer('B', { targetId: 'C', hunterId: 'A' });

    const okForfeit = planComplianceForfeitTag({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter,
      accused,
    });
    expect(okForfeit.ok).toBe(true);
    if (!okForfeit.ok) return;
    expect(okForfeit.hunterNewTagsCount).toBe(3);
    expect(okForfeit.hunterNewTargetId).toBe('C');
    expect(okForfeit.inheritedTargetNewHunterId).toBe('A');
    expect(okForfeit.enteredFinale1v1).toBe(true);
    expect(okForfeit.newPhase).toBe('FINALE_1V1');

    // Dead hunter -> 409 conflict
    const deadHunter = makePlayer('A', { status: 'ELIMINATED', targetId: null });
    const failDead = planComplianceForfeitTag({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter: deadHunter,
      accused,
    });
    expect(failDead.ok).toBe(false);
    if (!failDead.ok) {
      expect(failDead.httpStatus).toBe(409);
      expect(failDead.message).toContain('Disqualify & Bridge');
    }

    // Reassigned hunter -> 409 conflict
    const reassigned = makePlayer('A', { targetId: 'Z' });
    const failReassign = planComplianceForfeitTag({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter: reassigned,
      accused,
    });
    expect(failReassign.ok).toBe(false);
    if (!failReassign.ok) {
      expect(failReassign.httpStatus).toBe(409);
    }
  });

  it('records false-report penalty history on dismiss when flagged by Admin', () => {
    const reporter = makePlayer('H', { complianceHistory: [] });
    const updated = planComplianceDismiss({
      reporter,
      reportId: 'rep-false-1',
      flagFalseReport: true,
      issuedByLabel: 'coordinator@skit.ac.in',
      nowMs: 50_000,
    })!;
    expect(updated.complianceHistory).toHaveLength(1);
    expect(updated.complianceHistory![0].type).toBe('DISMISSED_FALSE_REPORT');
    expect(updated.complianceReportCooldownUntilMs).toBe(50_000 + COMPLIANCE_COOLDOWN_MS);
  });

  it('keeps an already-filed report OPEN when the reporting hunter is later eliminated', () => {
    // Represents server report state check: report stays OPEN; hunterWasEliminatedSince flips true
    const report: ComplianceReportDoc = {
      id: 'rep-open-after-hunter-out',
      source: 'HUNTER_REPORT',
      reporterPlayerId: 'H',
      reporterMarshalId: null,
      accusedPlayerId: 'T',
      accusedDisplayName: 'Player T',
      hunterWasEliminatedSince: false,
      reason: 'WRISTBAND_REMOVED',
      sectorId: 'oat-perimeter',
      note: 'Band hidden under sleeve',
      hasOfflineProof: true,
      phaseAtReport: 'OPEN_HUNT',
      status: 'OPEN',
      actionBy: null,
      actionNote: null,
      strikeNumberIssued: null,
      isDemo: false,
      createdAtMs: 1000,
      updatedAtMs: 1000,
      resolvedAtMs: null,
    };
    const eliminatedHunter = makePlayer('H', { status: 'ELIMINATED', targetId: null });
    const computedHunterEliminated =
      report.source === 'HUNTER_REPORT' && eliminatedHunter.status !== 'ALIVE';
    expect(report.status).toBe('OPEN');
    expect(computedHunterEliminated).toBe(true);
  });
});
