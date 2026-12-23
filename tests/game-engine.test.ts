import { describe, expect, it } from 'vitest';
import {
  assertCycleInvariants,
  buildClosedLoop,
  buildLeaderboard,
  checkCodeLockout,
  computeWinners,
  formatPublicEliminationMessage,
  hashBackupCode,
  planDisputeRevert,
  planLateJoinSplice,
  planPlayerRemovalBridge,
  planTagExecution,
  planWaveClose,
  recordFailedCodeAttempt,
} from '@/lib/game-engine';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import {
  BACKUP_CODE_LOCKOUT_MS,
  BACKUP_CODE_MAX_ATTEMPTS,
} from '@/lib/constants';
import type { PlayerAdminDoc } from '@/types/game';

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
    isDemo: false,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe('buildClosedLoop invariants', () => {
  it('builds a single Hamiltonian cycle with zero self-loops for N=25', () => {
    const ids = Array.from({ length: 25 }, (_, i) => `p${i}`);
    const loop = buildClosedLoop(ids);
    expect(loop).toHaveLength(25);
    expect(() => assertCycleInvariants(loop)).not.toThrow();
  });

  it('builds a valid 2-player mutual cycle', () => {
    const loop = buildClosedLoop(['a', 'b']);
    expect(loop).toHaveLength(2);
    expect(() => assertCycleInvariants(loop)).not.toThrow();
    const map = new Map(loop.map((n) => [n.playerId, n]));
    expect(map.get('a')?.targetId).toBe('b');
    expect(map.get('b')?.targetId).toBe('a');
  });

  it('throws when fewer than 2 players or duplicates are passed', () => {
    expect(() => buildClosedLoop(['only-one'])).toThrow();
    expect(() => buildClosedLoop(['a', 'a', 'b'])).toThrow();
  });
});

describe('planTagExecution atomic transitions', () => {
  it('eliminates target, increments hunter tags, and inherits target pointer', () => {
    const hunter = makePlayer('A', { targetId: 'B', hunterId: 'C', tagsCount: 1 });
    const target = makePlayer('B', {
      targetId: 'C',
      hunterId: 'A',
      qrToken: 'secret-B',
      backupCode: '4829',
      backupCodeHash: hashBackupCode('4829', 'test-salt'),
    });

    const res = planTagExecution({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter,
      target,
      method: 'QR',
      tokenOrCode: 'secret-B',
      nowMs: 5000,
      salt: 'test-salt',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.newAliveCount).toBe(2);
    expect(res.enteredFinale1v1).toBe(true);
    expect(res.newPhase).toBe('FINALE_1V1');
    expect(res.hunterNewTargetId).toBe('C');
    expect(res.inheritedTargetNewHunterId).toBe('A');
    expect(res.hunterNewTagsCount).toBe(2);
  });

  it('concludes round and crowns Champion on final 1v1 tag', () => {
    const hunter = makePlayer('A', { targetId: 'B', hunterId: 'B', tagsCount: 3 });
    const target = makePlayer('B', {
      targetId: 'A',
      hunterId: 'A',
      backupCode: '0042',
      backupCodeHash: hashBackupCode('0042', 'test-salt'),
    });

    const res = planTagExecution({
      phase: 'FINALE_1V1',
      aliveCount: 2,
      hunter,
      target,
      method: 'CODE',
      tokenOrCode: '0042',
      nowMs: 9000,
      salt: 'test-salt',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.gameEnded).toBe(true);
    expect(res.newPhase).toBe('ENDED');
    expect(res.newAliveCount).toBe(1);
    expect(res.hunterNewTargetId).toBeNull();
    expect(res.inheritedTargetNewHunterId).toBeNull();
  });

  it('rejects race-condition double scan cleanly when target already eliminated', () => {
    const hunter = makePlayer('A', { targetId: 'B', hunterId: 'B' });
    const target = makePlayer('B', { status: 'ELIMINATED', targetId: null, hunterId: null });

    const res = planTagExecution({
      phase: 'ENDED',
      aliveCount: 1,
      hunter,
      target,
      method: 'QR',
      tokenOrCode: 'token-B',
      nowMs: 9001,
      salt: 'test-salt',
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.httpStatus).toBe(409);
    expect(res.message).toContain('Round concluded');
  });

  it('enforces 5 wrong backup code attempts -> 3-minute lockout without leaking ownership', () => {
    const now = 100_000;
    let hunter = makePlayer('A', { targetId: 'B', hunterId: 'C' });
    const target = makePlayer('B', {
      targetId: 'C',
      hunterId: 'A',
      backupCode: '7777',
      backupCodeHash: hashBackupCode('7777', 'test-salt'),
    });

    for (let i = 1; i <= BACKUP_CODE_MAX_ATTEMPTS; i++) {
      const attempt = recordFailedCodeAttempt(hunter, now + i * 1000);
      hunter = {
        ...hunter,
        failedCodeAttempts: attempt.failedCodeAttempts,
        failedCodeWindowStartMs: attempt.failedCodeWindowStartMs,
        codeLockoutUntilMs: attempt.codeLockoutUntilMs,
      };
      if (i < BACKUP_CODE_MAX_ATTEMPTS) {
        expect(attempt.lockedNow).toBe(false);
      } else {
        expect(attempt.lockedNow).toBe(true);
        expect(attempt.codeLockoutUntilMs).toBe(now + i * 1000 + BACKUP_CODE_LOCKOUT_MS);
      }
    }

    const lockoutState = checkCodeLockout(hunter, now + 10_000);
    expect(lockoutState.locked).toBe(true);

    const blocked = planTagExecution({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter,
      target,
      method: 'CODE',
      tokenOrCode: '7777',
      nowMs: now + 10_000,
      salt: 'test-salt',
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.httpStatus).toBe(429);
  });
});

describe('spliceLateJoiner & removePlayerFromLoop', () => {
  it('splices a late joiner into U -> New -> V without disturbing other nodes', () => {
    const anchor = makePlayer('U', { targetId: 'V', hunterId: 'Z' });
    const splice = planLateJoinSplice(anchor, 'NEW');
    expect(splice.anchorNewTargetId).toBe('NEW');
    expect(splice.lateJoinerHunterId).toBe('U');
    expect(splice.lateJoinerTargetId).toBe('V');
    expect(splice.previousTargetNewHunterId).toBe('NEW');

    // Verify full cycle invariant after splicing into 3-node loop
    const updatedCycle = [
      { playerId: 'Z', hunterId: 'V', targetId: 'U' },
      { playerId: 'U', hunterId: 'Z', targetId: 'NEW' },
      { playerId: 'NEW', hunterId: 'U', targetId: 'V' },
      { playerId: 'V', hunterId: 'NEW', targetId: 'Z' },
    ];
    expect(() => assertCycleInvariants(updatedCycle)).not.toThrow();
  });

  it('bridges DQ removal cleanly and triggers FINALE_1V1 when 3 -> 2', () => {
    const dqPlayer = makePlayer('B', { hunterId: 'A', targetId: 'C' });
    const bridge = planPlayerRemovalBridge(dqPlayer, 3, 'OPEN_HUNT');
    expect(bridge.prevId).toBe('A');
    expect(bridge.prevNewTargetId).toBe('C');
    expect(bridge.nextId).toBe('C');
    expect(bridge.nextNewHunterId).toBe('A');
    expect(bridge.newAliveCount).toBe(2);
    expect(bridge.newPhase).toBe('FINALE_1V1');
    expect(bridge.gameEnded).toBe(false);
  });
});

describe('dispute revert & wave close', () => {
  it('reverts a clean elimination back to Hunter -> Target -> Inherited', () => {
    const hunter = makePlayer('A', { targetId: 'C', tagsCount: 2 });
    const target = makePlayer('B', { status: 'ELIMINATED' });
    const res = planDisputeRevert({
      hunter,
      eliminatedTarget: target,
      inheritedTargetId: 'C',
      inheritedTargetStatus: 'ALIVE',
      aliveCount: 4,
      currentPhase: 'OPEN_HUNT',
    });
    expect(res.ok).toBe(true);
    expect(res.hunterNewTargetId).toBe('B');
    expect(res.hunterNewTagsCount).toBe(1);
    expect(res.restoredTargetTargetId).toBe('C');
    expect(res.newAliveCount).toBe(5);
  });

  it('detects chained elimination conflict unless forceOverride is passed', () => {
    const hunter = makePlayer('A', { targetId: 'D', tagsCount: 3 });
    const target = makePlayer('B', { status: 'ELIMINATED' });
    const conflict = planDisputeRevert({
      hunter,
      eliminatedTarget: target,
      inheritedTargetId: 'C',
      inheritedTargetStatus: 'ELIMINATED',
      aliveCount: 3,
      currentPhase: 'OPEN_HUNT',
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.conflict).toBe(true);

    const forced = planDisputeRevert({
      hunter,
      eliminatedTarget: target,
      inheritedTargetId: 'C',
      inheritedTargetStatus: 'ELIMINATED',
      aliveCount: 3,
      currentPhase: 'OPEN_HUNT',
      forceOverride: true,
    });
    expect(forced.ok).toBe(true);
    expect(forced.restoredTargetTargetId).toBe('D');
  });

  it('exposes only alive players who missed Blackout Wave check-in', () => {
    const alive = [
      makePlayer('A', { lastSectorId: 'canteen-outskirts' }),
      makePlayer('B', { lastSectorId: 'oat-perimeter' }),
      makePlayer('C', { lastSectorId: null }),
    ];
    const exposed = planWaveClose(alive, new Set(['B']));
    expect(exposed).toEqual([
      { playerId: 'A', lastSectorId: 'canteen-outskirts' },
      { playerId: 'C', lastSectorId: null },
    ]);
  });
});

describe('dual win conditions, attribution masking & QR codec', () => {
  it('picks Champion among survivors by tags tiebreaker and Top Hunter across ALL players', () => {
    const players = [
      makePlayer('A', { status: 'ELIMINATED', tagsCount: 5, lastTagAtMs: 200 }),
      makePlayer('B', { status: 'ALIVE', tagsCount: 2, lastTagAtMs: 500 }),
      makePlayer('C', { status: 'ALIVE', tagsCount: 2, lastTagAtMs: 300 }),
    ];
    const w = computeWinners(players);
    expect(w.winnerPlayerId).toBe('C'); // Earlier lastTagAtMs wins tiebreak
    expect(w.topHunterPlayerIds).toEqual(['A']); // Eliminated hunter still wins Top Hunter!
    expect(w.topHunterTags).toBe(5);
  });

  it('masks hunter names strictly in ANONYMIZED and pre-reveal DELAYED modes', () => {
    const anon = formatPublicEliminationMessage({
      hunterName: 'Aarav',
      targetName: 'Priya',
      sectorName: 'Canteen Outskirts',
      attributionMode: 'ANONYMIZED',
      gameEnded: false,
      postGameRevealUnlocked: false,
    });
    expect(anon).toBe('Priya was eliminated in Canteen Outskirts.');
    expect(anon).not.toContain('Aarav');

    const revealed = formatPublicEliminationMessage({
      hunterName: 'Aarav',
      targetName: 'Priya',
      sectorName: 'Canteen Outskirts',
      attributionMode: 'DELAYED',
      gameEnded: true,
      postGameRevealUnlocked: true,
    });
    expect(revealed).toBe('Aarav eliminated Priya in Canteen Outskirts.');
  });

  it('masks leaderboard names when showNames is false', () => {
    const lb = buildLeaderboard([makePlayer('A', { badgeNumber: 7, displayName: 'Kabir', tagsCount: 3 })], false);
    expect(lb[0].displayLabel).toBe('UNIT-007');
    expect(lb[0].displayLabel).not.toContain('Kabir');
  });

  it('parses typed QR prefixes and explains wrong QR scans clearly', () => {
    expect(parseQrPayload('BLK:TAG:abc123').kind).toBe('TAG');
    expect(parseQrPayload('BLK:CHK:xyz').kind).toBe('CHECKPOINT');
    expect(parseQrPayload('BLK:CLAIM:A7K9M2').kind).toBe('CLAIM');
    expect(describeWrongQrError('TAG', 'CHECKPOINT')).toContain('Checkpoint QR');
  });
});
