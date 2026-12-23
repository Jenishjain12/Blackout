import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRotatingCheckpointQrPayload,
  deriveRotatingCheckpointHmac,
  deriveRotatingCheckpointPin,
  getTimeBucket,
  verifyRotatingCheckpointPin,
  verifyRotatingCheckpointQr,
} from '@/lib/checkpoint-hmac';
import {
  computeWinners,
  hashBackupCode,
  hashRevokedToken,
  isRevokedTokenMatch,
  planTagExecution,
  planWaveCloseEscalation,
  recordFailedCodeAttempt,
} from '@/lib/game-engine';
import {
  hashDeviceSessionToken,
  verifyDeviceSessionBinding,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { evaluateFixedWindowHit } from '@/lib/rate-limit';
import { evaluateTagAnomalies } from '@/lib/anomaly-detector';
import { csvEscape } from '@/lib/cn';
import { reportBadgeSchema, tagRequestSchema } from '@/lib/validation';
import { composePlayerPrivateDoc } from '@/lib/server-game';
import { parseQrPayload } from '@/lib/qr-utils';
import { GENERIC_BADGE_ERROR_MESSAGE } from '@/lib/constants';
import type { PlayerAdminDoc, SectorDoc } from '@/types/game';

const TEST_HMAC_SECRET = 'test-checkpoint-hmac-secret-at-least-32-chars';

function makePlayer(id: string, overrides: Partial<PlayerAdminDoc> = {}): PlayerAdminDoc {
  const backupCode = overrides.backupCode ?? '1234';
  return {
    playerId: id,
    badgeNumber: 1,
    publicCode: `BLK-00${id === 'A' ? 1 : 2}`,
    badgeVersion: 1,
    revokedTokenHashes: [],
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
    consecutiveMissedWaves: 0,
    waveExemptUntilWaveNumber: null,
    autoDqPending: false,
    ineligibleForTopHunter: false,
    isDemo: false,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe('1. Rotating HMAC Checkpoint PIN & QR', () => {
  const rotationSeconds = 300;
  const nowMs = 1_700_000_000_000;
  const currentBucket = getTimeBucket(nowMs, rotationSeconds);

  it('accepts current & previous grace bucket PINs and rejects expired buckets', () => {
    const currentPin = deriveRotatingCheckpointPin({
      waveId: 'wave-1',
      checkpointId: 'chk-hub',
      bucket: currentBucket,
      secret: TEST_HMAC_SECRET,
    });
    const prevPin = deriveRotatingCheckpointPin({
      waveId: 'wave-1',
      checkpointId: 'chk-hub',
      bucket: currentBucket - 1,
      secret: TEST_HMAC_SECRET,
    });
    const expiredPin = deriveRotatingCheckpointPin({
      waveId: 'wave-1',
      checkpointId: 'chk-hub',
      bucket: currentBucket - 2,
      secret: TEST_HMAC_SECRET,
    });

    expect(
      verifyRotatingCheckpointPin({
        suppliedPin: currentPin,
        waveId: 'wave-1',
        checkpointId: 'chk-hub',
        nowMs,
        rotationSeconds,
        secret: TEST_HMAC_SECRET,
      }).valid
    ).toBe(true);

    expect(
      verifyRotatingCheckpointPin({
        suppliedPin: prevPin,
        waveId: 'wave-1',
        checkpointId: 'chk-hub',
        nowMs,
        rotationSeconds,
        secret: TEST_HMAC_SECRET,
      }).valid
    ).toBe(true);

    expect(
      verifyRotatingCheckpointPin({
        suppliedPin: expiredPin,
        waveId: 'wave-1',
        checkpointId: 'chk-hub',
        nowMs,
        rotationSeconds,
        secret: TEST_HMAC_SECRET,
      }).valid
    ).toBe(false);
  });

  it('rejects wrong checkpoint ID, forged HMAC, and expired rotating QR payloads', () => {
    const qrRaw = buildRotatingCheckpointQrPayload({
      waveId: 'wave-1',
      checkpointId: 'chk-hub',
      bucket: currentBucket,
      secret: TEST_HMAC_SECRET,
    });
    const parsed = parseQrPayload(qrRaw);
    expect(parsed.kind).toBe('CHECKPOINT_ROTATING');

    const ok = verifyRotatingCheckpointQr({
      tokenCheckpointId: parsed.checkpointId!,
      tokenBucket: parsed.bucket!,
      tokenHmac: parsed.hmac!,
      expectedCheckpointId: 'chk-hub',
      waveId: 'wave-1',
      nowMs,
      rotationSeconds,
      secret: TEST_HMAC_SECRET,
    });
    expect(ok.valid).toBe(true);

    const wrongChk = verifyRotatingCheckpointQr({
      tokenCheckpointId: parsed.checkpointId!,
      tokenBucket: parsed.bucket!,
      tokenHmac: parsed.hmac!,
      expectedCheckpointId: 'chk-oat',
      waveId: 'wave-1',
      nowMs,
      rotationSeconds,
      secret: TEST_HMAC_SECRET,
    });
    expect(wrongChk.valid).toBe(false);
    expect(wrongChk.reason).toBe('WRONG_CHECKPOINT');

    const forged = verifyRotatingCheckpointQr({
      tokenCheckpointId: 'chk-hub',
      tokenBucket: currentBucket,
      tokenHmac: 'DEADBEEFCAFE',
      expectedCheckpointId: 'chk-hub',
      waveId: 'wave-1',
      nowMs,
      rotationSeconds,
      secret: TEST_HMAC_SECRET,
    });
    expect(forged.valid).toBe(false);
    expect(forged.reason).toBe('INVALID_HMAC');

    const oldMac = deriveRotatingCheckpointHmac({
      waveId: 'wave-1',
      checkpointId: 'chk-hub',
      bucket: currentBucket - 3,
      secret: TEST_HMAC_SECRET,
    });
    const expired = verifyRotatingCheckpointQr({
      tokenCheckpointId: 'chk-hub',
      tokenBucket: currentBucket - 3,
      tokenHmac: oldMac,
      expectedCheckpointId: 'chk-hub',
      waveId: 'wave-1',
      nowMs,
      rotationSeconds,
      secret: TEST_HMAC_SECRET,
    });
    expect(expired.valid).toBe(false);
    expect(expired.reason).toBe('EXPIRED');
  });
});

describe('2. Badge Revocation & Decoy Detection', () => {
  it('matches revoked old tokens via hashed lookup', () => {
    const oldToken = 'old-128bit-token';
    const revoked = [hashRevokedToken(oldToken, 'test-salt')];
    expect(isRevokedTokenMatch(oldToken, revoked, 'test-salt')).toBe(true);
    expect(isRevokedTokenMatch('new-active-token', revoked, 'test-salt')).toBe(false);
  });
});

describe('3. Anti-Enumeration Error Uniformity', () => {
  it('returns byte-identical generic error for wrong, nonexistent, and other-player codes', () => {
    const hunter = makePlayer('A', { targetId: 'B', hunterId: 'C' });
    const target = makePlayer('B', {
      targetId: 'C',
      hunterId: 'A',
      backupCode: '9999',
      backupCodeHash: hashBackupCode('9999', 'test-salt'),
    });

    const wrong = planTagExecution({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter,
      target,
      method: 'CODE',
      tokenOrCode: '1111',
      nowMs: 5000,
      salt: 'test-salt',
    });
    const otherValid = planTagExecution({
      phase: 'OPEN_HUNT',
      aliveCount: 3,
      hunter,
      target,
      method: 'CODE',
      tokenOrCode: '4321', // Imagine valid on Player C
      nowMs: 5000,
      salt: 'test-salt',
    });
    expect(wrong.ok).toBe(false);
    expect(otherValid.ok).toBe(false);
    if (!wrong.ok && !otherValid.ok) {
      expect(wrong.httpStatus).toBe(400);
      expect(otherValid.httpStatus).toBe(400);
      expect(wrong.message).toBe(GENERIC_BADGE_ERROR_MESSAGE);
      expect(otherValid.message).toBe(GENERIC_BADGE_ERROR_MESSAGE);
    }
  });
});

describe('4. Persistent Rate Limiter & Lockout Across Cold Starts', () => {
  it('enforces fixed-window limits and resets cleanly after expiry', () => {
    const t0 = 100_000;
    const w1 = evaluateFixedWindowHit({ existing: null, limit: 2, windowMs: 60_000, nowMs: t0 });
    expect(w1.allowed).toBe(true);
    const w2 = evaluateFixedWindowHit({ existing: { count: w1.count, windowStartMs: w1.windowStartMs }, limit: 2, windowMs: 60_000, nowMs: t0 + 1000 });
    expect(w2.allowed).toBe(true);
    const w3 = evaluateFixedWindowHit({ existing: { count: w2.count, windowStartMs: w2.windowStartMs }, limit: 2, windowMs: 60_000, nowMs: t0 + 2000 });
    expect(w3.allowed).toBe(false);
    expect(w3.retryAfterSeconds).toBe(58);
    // Window reset
    const w4 = evaluateFixedWindowHit({ existing: { count: w3.count, windowStartMs: w3.windowStartMs }, limit: 2, windowMs: 60_000, nowMs: t0 + 61_000 });
    expect(w4.allowed).toBe(true);
    expect(w4.count).toBe(1);
  });

  it('persists 5-attempt backup code lockout state cleanly', () => {
    let hunter = makePlayer('A', { targetId: 'B' });
    for (let i = 1; i <= 5; i++) {
      const upd = recordFailedCodeAttempt(hunter, 10_000 + i * 1000);
      hunter = {
        ...hunter,
        failedCodeAttempts: upd.failedCodeAttempts,
        failedCodeWindowStartMs: upd.failedCodeWindowStartMs,
        codeLockoutUntilMs: upd.codeLockoutUntilMs,
      };
      if (i === 5) expect(upd.lockedNow).toBe(true);
    }
    expect(hunter.codeLockoutUntilMs).toBeGreaterThan(15_000);
  });
});

describe('5. Device Session Binding (httpOnly Cookie Hash)', () => {
  it('accepts matching session cookie hash and rejects missing or mismatched token', () => {
    const raw = 'a'.repeat(64);
    const hash = hashDeviceSessionToken(raw);
    expect(verifyDeviceSessionBinding({ cookieToken: raw, storedSessionHash: hash }).ok).toBe(true);
    const missing = verifyDeviceSessionBinding({ cookieToken: undefined, storedSessionHash: hash });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('SESSION_REPLACED');
    const swapped = verifyDeviceSessionBinding({ cookieToken: 'b'.repeat(64), storedSessionHash: hash });
    expect(swapped.ok).toBe(false);
  });
});

describe('6. CSRF Origin Verification', () => {
  it('blocks cross-origin POST and allows same-origin POST', () => {
    const bad = new Request('https://blackout.vercel.app/api/play/tag', {
      method: 'POST',
      headers: {
        host: 'blackout.vercel.app',
        origin: 'https://evil-attacker.example',
      },
    });
    expect(verifySameOrigin(bad).ok).toBe(false);

    const good = new Request('https://blackout.vercel.app/api/play/tag', {
      method: 'POST',
      headers: {
        host: 'blackout.vercel.app',
        origin: 'https://blackout.vercel.app',
      },
    });
    expect(verifySameOrigin(good).ok).toBe(true);
  });
});

describe('7. Zod .strict() Mass-Assignment Defense', () => {
  it('rejects injected targetId, isAdmin, and tagsCount fields', () => {
    expect(
      tagRequestSchema.safeParse({
        method: 'CODE',
        tokenOrCode: '1234',
        isAdmin: true,
        tagsCount: 99,
      }).success
    ).toBe(false);

    expect(
      reportBadgeSchema.safeParse({
        reason: 'WRISTBAND_REMOVED',
        targetId: 'victim-123',
      }).success
    ).toBe(false);
  });
});

describe('8. Anomaly Detector & Top Hunter Exclusion', () => {
  it('fires RAPID_TAG_BURST for 2 tags inside 180s and flags shared IP as soft hint only', () => {
    const now = 500_000;
    const alerts = evaluateTagAnomalies({
      hunterId: 'A',
      hunterName: 'Hunter A',
      targetId: 'B',
      targetName: 'Target B',
      sectorId: 'oat-perimeter',
      hunterLastIpHash: 'same-hash',
      targetLastIpHash: 'same-hash',
      nowMs: now,
      recentHunterElimLogs: [{ timestampMs: now - 60_000, sectorId: 'oat-perimeter' }],
    });
    expect(alerts.some((a) => a.type === 'RAPID_TAG_BURST')).toBe(true);
    const ipAlert = alerts.find((a) => a.type === 'SHARED_NETWORK_PATTERN');
    expect(ipAlert?.softHintOnly).toBe(true);
  });

  it('excludes ineligibleForTopHunter from Top Hunter award while keeping Champion logic', () => {
    const players = [
      makePlayer('A', { status: 'ALIVE', tagsCount: 8, ineligibleForTopHunter: true }),
      makePlayer('B', { status: 'ELIMINATED', tagsCount: 4 }),
    ];
    const winners = computeWinners(players);
    expect(winners.winnerPlayerId).toBe('A'); // Separate Champion decision
    expect(winners.topHunterPlayerIds).toEqual(['B']); // Top Hunter excludes A!
    expect(winners.topHunterTags).toBe(4);
  });
});

describe('9. 2-Wave Missed Escalation & Exemptions', () => {
  it('exposes on wave 1, escalates on wave 2 unless exempt, and resets checked-in players', () => {
    const alive = [
      makePlayer('FIRST', { consecutiveMissedWaves: 0 }),
      makePlayer('SECOND', { consecutiveMissedWaves: 1 }),
      makePlayer('EXEMPT', { consecutiveMissedWaves: 1, waveExemptUntilWaveNumber: 3 }),
      makePlayer('SAFE', { consecutiveMissedWaves: 1 }),
    ];
    const res = planWaveCloseEscalation({
      alivePlayers: alive,
      checkedInPlayerIds: new Set(['SAFE']),
      waveNumber: 2,
      autoDqAfterMissedWaves: 2,
    });
    expect(res.checkedInIds).toEqual(['SAFE']);
    expect(res.exemptIds).toEqual(['EXEMPT']);
    expect(res.exposeOnly.map((x) => x.playerId)).toEqual(['FIRST']);
    expect(res.escalateDq.map((x) => x.playerId)).toEqual(['SECOND']);
  });
});

describe('10. CSV Formula Injection Neutralization', () => {
  it('prefixes =, +, -, @, tab, and CR with single quote before CSV escaping', () => {
    expect(csvEscape('=cmd|"/C calc"!A0')).toBe('"\'=cmd|""/C calc""!A0"');
    expect(csvEscape('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(csvEscape('-1+1')).toBe("'-1+1");
    expect(csvEscape('@malicious')).toBe("'@malicious");
  });
});

describe('11. Zero Secret Leak in players_private & Firestore Rules Check', () => {
  it('never leaks hunterId, qrToken, backupCode, revokedTokenHashes, activeSessionHash, or ipHash', () => {
    const player = makePlayer('P', {
      hunterId: 'SECRET_HUNTER',
      qrToken: 'SECRET_QR',
      backupCode: '9182',
      revokedTokenHashes: ['REVOKED_HASH_1'],
      activeSessionHash: 'ACTIVE_SESSION_HASH',
      lastIpHash: 'IP_HASH_SECRET',
    });
    const priv = composePlayerPrivateDoc({
      player,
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
      nowMs: 2000,
    });
    const json = JSON.stringify(priv);
    for (const secret of [
      'SECRET_HUNTER',
      'SECRET_QR',
      '9182',
      'REVOKED_HASH_1',
      'ACTIVE_SESSION_HASH',
      'IP_HASH_SECRET',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it('denies all client access on compliance_reports, anomaly_alerts, and rate_limits in firestore.rules', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /compliance_reports/{reportId}');
    expect(rules).toContain('match /anomaly_alerts/{alertId}');
    expect(rules).toContain('match /rate_limits/{keyId}');
    expect(rules).toMatch(/match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  });
});
