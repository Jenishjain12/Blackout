// ==============================================================================
// BLACKOUT // CORE GAME SYSTEMS ENGINE (Pure, Deterministic, Unit-Testable)
// Zero Firestore imports — safe to run in unit tests and inside Transactions.
// ==============================================================================

import crypto from 'node:crypto';
import type {
  AttributionMode,
  ComplianceHistoryEntry,
  ComplianceReason,
  ComplianceWarning,
  GamePhase,
  LeaderboardEntry,
  PlayerAdminDoc,
  PlayerPrivateWarning,
} from '@/types/game';
import {
  BACKUP_CODE_LOCKOUT_MS,
  BACKUP_CODE_MAX_ATTEMPTS,
  BACKUP_CODE_WINDOW_MS,
  COMPLIANCE_ALLOWED_REPORT_PHASES,
  COMPLIANCE_COOLDOWN_MS,
  COMPLIANCE_DEFAULT_WARNING_MESSAGES,
  COMPLIANCE_MAX_REPORTS_PER_GAME,
  COMPLIANCE_REASON_LABELS,
  DEFAULT_AUTO_DQ_MISSED_WAVES,
  GENERIC_BADGE_ERROR_MESSAGE,
  TAG_ALLOWED_PHASES,
} from '@/lib/constants';
import { getBackupCodeSaltStrict } from '@/lib/env';

const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes 0/O/1/I

export function generateJoinCode(existingCodes?: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += JOIN_CODE_ALPHABET[crypto.randomInt(0, JOIN_CODE_ALPHABET.length)];
    }
    if (!existingCodes || !existingCodes.has(code)) {
      return code;
    }
  }
  throw new Error('Failed to generate unique join code after 200 attempts.');
}

export function generateQrToken(): string {
  return crypto.randomBytes(16).toString('hex'); // 128-bit unguessable hex
}

export function generateBackupCode(existingCodes?: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 500; attempt++) {
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!existingCodes || !existingCodes.has(code)) {
      return code;
    }
  }
  throw new Error('Failed to generate unique 4-digit backup code.');
}

export function generateRotatingWaveCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += JOIN_CODE_ALPHABET[crypto.randomInt(0, JOIN_CODE_ALPHABET.length)];
  }
  return code;
}

export function formatPublicCode(badgeNumber: number): string {
  return `BLK-${String(Math.max(1, badgeNumber)).padStart(3, '0')}`;
}

export function hashRevokedToken(token: string, salt = getBackupCodeSalt()): string {
  return crypto
    .createHash('sha256')
    .update(`revoked:${salt}:${token.trim()}`)
    .digest('hex');
}

export function isRevokedTokenMatch(
  candidate: string,
  revokedHashes: readonly string[] | undefined,
  salt = getBackupCodeSalt()
): boolean {
  if (!revokedHashes || revokedHashes.length === 0) return false;
  const hashed = hashRevokedToken(candidate, salt);
  for (const h of revokedHashes) {
    if (timingSafeEqualStr(hashed, h)) return true;
  }
  return false;
}

export function getBackupCodeSalt(): string {
  return getBackupCodeSaltStrict();
}

export function hashBackupCode(code: string, salt = getBackupCodeSalt()): string {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${code.trim()}`)
    .digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to keep timing flat
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Cryptographically seeded Fisher-Yates shuffle.
 */
export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export interface LoopAssignment {
  playerId: string;
  targetId: string;
  hunterId: string;
}

/**
 * Generates a single closed directed Hamiltonian cycle over `playerIds` (N >= 2).
 * Verifies in-degree === 1, out-degree === 1, zero self-loops, and cycle length === N.
 */
export function buildClosedLoop(
  playerIds: readonly string[],
  shuffleFn: <T>(arr: readonly T[]) => T[] = cryptoShuffle
): LoopAssignment[] {
  if (playerIds.length < 2) {
    throw new Error('At least 2 players are required to build a closed target loop.');
  }
  const unique = new Set(playerIds);
  if (unique.size !== playerIds.length) {
    throw new Error('Duplicate player IDs supplied to buildClosedLoop.');
  }

  const ordered = shuffleFn(playerIds);
  const n = ordered.length;
  const assignments: LoopAssignment[] = ordered.map((id, idx) => ({
    playerId: id,
    targetId: ordered[(idx + 1) % n],
    hunterId: ordered[(idx - 1 + n) % n],
  }));

  assertCycleInvariants(assignments);
  return assignments;
}

/**
 * Throws if `assignments` does not form one exact directed Hamiltonian cycle.
 */
export function assertCycleInvariants(assignments: readonly LoopAssignment[]): void {
  const n = assignments.length;
  if (n === 0) return;
  if (n === 1) {
    if (assignments[0].targetId || assignments[0].hunterId) {
      throw new Error('Single-survivor state must have null targetId and hunterId.');
    }
    return;
  }

  const byId = new Map<string, LoopAssignment>();
  const targetCounts = new Map<string, number>();
  const hunterCounts = new Map<string, number>();

  for (const node of assignments) {
    if (node.playerId === node.targetId || node.playerId === node.hunterId) {
      throw new Error(`Self-loop detected on player ${node.playerId}.`);
    }
    byId.set(node.playerId, node);
    targetCounts.set(node.targetId, (targetCounts.get(node.targetId) ?? 0) + 1);
    hunterCounts.set(node.hunterId, (hunterCounts.get(node.hunterId) ?? 0) + 1);
  }

  for (const node of assignments) {
    if (targetCounts.get(node.playerId) !== 1) {
      throw new Error(`Invariant violation: player ${node.playerId} in-degree != 1.`);
    }
    if (hunterCounts.get(node.playerId) !== 1) {
      throw new Error(`Invariant violation: player ${node.playerId} out-degree != 1.`);
    }
    const targetNode = byId.get(node.targetId);
    if (!targetNode || targetNode.hunterId !== node.playerId) {
      throw new Error(`Broken doubly-linked edge ${node.playerId} -> ${node.targetId}.`);
    }
  }

  // Walk entire cycle from node[0] and ensure all N nodes visited exactly once
  const visited = new Set<string>();
  let cursor = assignments[0].playerId;
  for (let step = 0; step < n; step++) {
    if (visited.has(cursor)) {
      throw new Error(`Premature sub-cycle detected at step ${step} (length < ${n}).`);
    }
    visited.add(cursor);
    const current = byId.get(cursor);
    if (!current) {
      throw new Error(`Dangling target reference: ${cursor}.`);
    }
    cursor = current.targetId;
  }
  if (cursor !== assignments[0].playerId || visited.size !== n) {
    throw new Error('Cycle did not close back to starting node after N steps.');
  }
}

export interface RateLimitStatus {
  locked: boolean;
  retryAfterSeconds: number;
}

export function checkCodeLockout(
  player: Pick<PlayerAdminDoc, 'codeLockoutUntilMs'>,
  nowMs: number
): RateLimitStatus {
  if (player.codeLockoutUntilMs && player.codeLockoutUntilMs > nowMs) {
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((player.codeLockoutUntilMs - nowMs) / 1000)),
    };
  }
  return { locked: false, retryAfterSeconds: 0 };
}

export interface FailedAttemptUpdate {
  failedCodeAttempts: number;
  failedCodeWindowStartMs: number;
  codeLockoutUntilMs: number | null;
  lockedNow: boolean;
  retryAfterSeconds: number;
  remainingAttempts: number;
}

export function recordFailedCodeAttempt(
  player: Pick<
    PlayerAdminDoc,
    'failedCodeAttempts' | 'failedCodeWindowStartMs' | 'codeLockoutUntilMs'
  >,
  nowMs: number
): FailedAttemptUpdate {
  const withinWindow =
    player.failedCodeWindowStartMs > 0 &&
    nowMs - player.failedCodeWindowStartMs <= BACKUP_CODE_WINDOW_MS;

  const attempts = withinWindow ? player.failedCodeAttempts + 1 : 1;
  const windowStart = withinWindow ? player.failedCodeWindowStartMs : nowMs;

  if (attempts >= BACKUP_CODE_MAX_ATTEMPTS) {
    return {
      failedCodeAttempts: 0,
      failedCodeWindowStartMs: 0,
      codeLockoutUntilMs: nowMs + BACKUP_CODE_LOCKOUT_MS,
      lockedNow: true,
      retryAfterSeconds: Math.ceil(BACKUP_CODE_LOCKOUT_MS / 1000),
      remainingAttempts: 0,
    };
  }

  return {
    failedCodeAttempts: attempts,
    failedCodeWindowStartMs: windowStart,
    codeLockoutUntilMs: null,
    lockedNow: false,
    retryAfterSeconds: 0,
    remainingAttempts: BACKUP_CODE_MAX_ATTEMPTS - attempts,
  };
}

export interface TagPlanInput {
  phase: GamePhase;
  aliveCount: number;
  hunter: Pick<
    PlayerAdminDoc,
    | 'playerId'
    | 'status'
    | 'targetId'
    | 'tagsCount'
    | 'failedCodeAttempts'
    | 'failedCodeWindowStartMs'
    | 'codeLockoutUntilMs'
  >;
  target: Pick<
    PlayerAdminDoc,
    'playerId' | 'status' | 'targetId' | 'hunterId' | 'qrToken' | 'backupCodeHash'
  >;
  method: 'QR' | 'CODE' | 'MARSHAL_MANUAL';
  tokenOrCode: string;
  nowMs: number;
  salt?: string;
}

export type TagPlanResult =
  | {
      ok: true;
      newAliveCount: number;
      newPhase: GamePhase;
      hunterNewTargetId: string | null;
      inheritedTargetNewHunterId: string | null;
      hunterNewTagsCount: number;
      gameEnded: boolean;
      enteredFinale1v1: boolean;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
      failedAttemptUpdate?: FailedAttemptUpdate;
      retryAfterSeconds?: number;
    };

/**
 * Validates and computes atomic state transitions for a tag attempt.
 * Constant-time token/code comparison prevents side-channel leaks and
 * error messages never reveal whether a code belongs to a different player.
 */
export function planTagExecution(input: TagPlanInput): TagPlanResult {
  const { phase, aliveCount, hunter, target, method, tokenOrCode, nowMs, salt } = input;

  if (!TAG_ALLOWED_PHASES.has(phase)) {
    if (phase === 'PAUSED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'GAME_PAUSED',
        message: 'Game is currently paused by coordinators. All tags are on hold.',
      };
    }
    if (phase === 'ENDED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ROUND_ENDED',
        message: 'Target already eliminated — Round concluded.',
      };
    }
    return {
      ok: false,
      httpStatus: 409,
      code: 'HUNT_NOT_ACTIVE',
      message: 'Eliminations are not active during this phase.',
    };
  }

  if (hunter.status !== 'ALIVE') {
    return {
      ok: false,
      httpStatus: 403,
      code: 'HUNTER_NOT_ALIVE',
      message: 'Only active players inside the loop can register eliminations.',
    };
  }

  if (method === 'CODE') {
    const lockout = checkCodeLockout(hunter, nowMs);
    if (lockout.locked) {
      return {
        ok: false,
        httpStatus: 429,
        code: 'CODE_LOCKED_OUT',
        message: `Too many invalid attempts. Backup code entry locked for ${lockout.retryAfterSeconds}s.`,
        retryAfterSeconds: lockout.retryAfterSeconds,
      };
    }
  }

  if (target.status !== 'ALIVE') {
    return {
      ok: false,
      httpStatus: 409,
      code: 'TARGET_ALREADY_ELIMINATED',
      message:
        aliveCount <= 1
          ? 'Target already eliminated — Round concluded.'
          : 'Your target was already eliminated or removed. Refreshing contract.',
    };
  }

  if (hunter.targetId !== target.playerId || target.hunterId !== hunter.playerId) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'NOT_ASSIGNED_TARGET',
      message: 'Invalid target assignment — verify you scanned your assigned target.',
    };
  }

  // Constant-time verification of QR token or salted 4-digit backup code
  let verified = false;
  if (method === 'QR') {
    verified = timingSafeEqualStr(tokenOrCode.trim(), target.qrToken);
  } else if (method === 'CODE') {
    const candidateHash = hashBackupCode(tokenOrCode.trim(), salt);
    verified = timingSafeEqualStr(candidateHash, target.backupCodeHash);
  } else if (method === 'MARSHAL_MANUAL') {
    const clean = tokenOrCode.trim();
    const candidateHash = hashBackupCode(clean, salt);
    verified =
      timingSafeEqualStr(clean, target.qrToken) ||
      timingSafeEqualStr(candidateHash, target.backupCodeHash);
  }

  if (!verified) {
    if (method === 'CODE') {
      const update = recordFailedCodeAttempt(hunter, nowMs);
      // Anti-enumeration: identical generic message regardless of whether code exists on another player
      return {
        ok: false,
        httpStatus: update.lockedNow ? 429 : 400,
        code: update.lockedNow ? 'CODE_LOCKED_OUT' : 'INVALID_BADGE',
        message: update.lockedNow
          ? `Too many invalid codes. Locked out for ${update.retryAfterSeconds}s.`
          : GENERIC_BADGE_ERROR_MESSAGE,
        failedAttemptUpdate: update,
        retryAfterSeconds: update.lockedNow ? update.retryAfterSeconds : undefined,
      };
    }
    return {
      ok: false,
      httpStatus: 400,
      code: 'INVALID_BADGE',
      message: GENERIC_BADGE_ERROR_MESSAGE,
    };
  }

  const newAliveCount = Math.max(1, aliveCount - 1);
  const gameEnded = newAliveCount === 1;
  const enteredFinale1v1 = newAliveCount === 2;

  let newPhase: GamePhase = phase;
  if (gameEnded) {
    newPhase = 'ENDED';
  } else if (enteredFinale1v1) {
    newPhase = 'FINALE_1V1';
  }

  // If only 1 survivor left, clear target/hunter pointers cleanly
  const hunterNewTargetId = gameEnded
    ? null
    : target.targetId === hunter.playerId
      ? hunter.playerId // Fallback unreachable when newAliveCount >= 2
      : target.targetId;

  const inheritedTargetNewHunterId = gameEnded ? null : hunter.playerId;

  return {
    ok: true,
    newAliveCount,
    newPhase,
    hunterNewTargetId,
    inheritedTargetNewHunterId,
    hunterNewTagsCount: hunter.tagsCount + 1,
    gameEnded,
    enteredFinale1v1,
  };
}

export interface SplicePlan {
  anchorHunterId: string;
  anchorNewTargetId: string;
  lateJoinerTargetId: string;
  lateJoinerHunterId: string;
  previousTargetId: string;
  previousTargetNewHunterId: string;
}

/**
 * Splices a late walk-in (`newPlayerId`) seamlessly between `anchor` (U) and `anchor.targetId` (V):
 * U -> V becomes U -> New -> V.
 */
export function planLateJoinSplice(
  anchor: Pick<PlayerAdminDoc, 'playerId' | 'status' | 'targetId'>,
  newPlayerId: string
): SplicePlan {
  if (anchor.status !== 'ALIVE' || !anchor.targetId) {
    throw new Error('Anchor player must be ALIVE with an active target to splice a late joiner.');
  }
  if (anchor.playerId === newPlayerId || anchor.targetId === newPlayerId) {
    throw new Error('Late joiner ID conflicts with existing loop edge.');
  }
  return {
    anchorHunterId: anchor.playerId,
    anchorNewTargetId: newPlayerId,
    lateJoinerHunterId: anchor.playerId,
    lateJoinerTargetId: anchor.targetId,
    previousTargetId: anchor.targetId,
    previousTargetNewHunterId: newPlayerId,
  };
}

export interface RemovalBridgePlan {
  prevId: string | null;
  prevNewTargetId: string | null;
  nextId: string | null;
  nextNewHunterId: string | null;
  newAliveCount: number;
  newPhase: GamePhase;
  gameEnded: boolean;
  enteredFinale1v1: boolean;
}

/**
 * Bridges around a disqualified or withdrawn player with ZERO tag points awarded.
 */
export function planPlayerRemovalBridge(
  target: Pick<PlayerAdminDoc, 'playerId' | 'status' | 'hunterId' | 'targetId'>,
  aliveCount: number,
  currentPhase: GamePhase
): RemovalBridgePlan {
  if (target.status !== 'ALIVE') {
    throw new Error('Only ALIVE players need loop bridging.');
  }

  const newAliveCount = Math.max(0, aliveCount - 1);
  const gameEnded = newAliveCount === 1;
  const enteredFinale1v1 = newAliveCount === 2;

  let newPhase: GamePhase = currentPhase;
  if (gameEnded && TAG_ALLOWED_PHASES.has(currentPhase)) {
    newPhase = 'ENDED';
  } else if (enteredFinale1v1 && (currentPhase === 'OPEN_HUNT' || currentPhase === 'SHRINKING_ZONE')) {
    newPhase = 'FINALE_1V1';
  }

  if (newAliveCount <= 1) {
    const survivorId = target.hunterId !== target.playerId ? target.hunterId : target.targetId;
    return {
      prevId: survivorId,
      prevNewTargetId: null,
      nextId: survivorId,
      nextNewHunterId: null,
      newAliveCount,
      newPhase,
      gameEnded,
      enteredFinale1v1: false,
    };
  }

  return {
    prevId: target.hunterId,
    prevNewTargetId: target.targetId,
    nextId: target.targetId,
    nextNewHunterId: target.hunterId,
    newAliveCount,
    newPhase,
    gameEnded: false,
    enteredFinale1v1,
  };
}

export interface DisputeRevertPlanResult {
  ok: boolean;
  conflict?: boolean;
  message: string;
  hunterNewTargetId?: string;
  hunterNewTagsCount?: number;
  restoredTargetHunterId?: string;
  restoredTargetTargetId?: string;
  inheritedTargetNewHunterId?: string | null;
  newAliveCount?: number;
  newPhase?: GamePhase;
}

/**
 * Reverts a wrongful elimination: Hunter -> Inherited becomes Hunter -> Target -> Inherited.
 */
export function planDisputeRevert(input: {
  hunter: Pick<PlayerAdminDoc, 'playerId' | 'status' | 'targetId' | 'tagsCount'>;
  eliminatedTarget: Pick<PlayerAdminDoc, 'playerId' | 'status'>;
  inheritedTargetId: string | null;
  inheritedTargetStatus: PlayerAdminDoc['status'] | null;
  aliveCount: number;
  currentPhase: GamePhase;
  forceOverride?: boolean;
}): DisputeRevertPlanResult {
  const {
    hunter,
    eliminatedTarget,
    inheritedTargetId,
    inheritedTargetStatus,
    aliveCount,
    currentPhase,
    forceOverride,
  } = input;

  if (eliminatedTarget.status !== 'ELIMINATED') {
    return {
      ok: false,
      message: 'Reporter is not currently marked ELIMINATED; cannot revert.',
    };
  }

  if (hunter.status !== 'ALIVE') {
    return {
      ok: false,
      conflict: true,
      message:
        'Hunter has subsequently been eliminated or disqualified. Manual loop override required.',
    };
  }

  // Case: this was the winning 1v1 elimination (game transitioned to ENDED)
  const wasFinal1v1Kill = aliveCount === 1 && currentPhase === 'ENDED';
  if (wasFinal1v1Kill) {
    return {
      ok: true,
      message: 'Final 1v1 elimination reverted. Both players restored to FINALE_1V1.',
      hunterNewTargetId: eliminatedTarget.playerId,
      hunterNewTagsCount: Math.max(0, hunter.tagsCount - 1),
      restoredTargetHunterId: hunter.playerId,
      restoredTargetTargetId: hunter.playerId,
      inheritedTargetNewHunterId: eliminatedTarget.playerId,
      newAliveCount: 2,
      newPhase: 'FINALE_1V1',
    };
  }

  if (!inheritedTargetId) {
    return {
      ok: false,
      conflict: true,
      message: 'Missing inherited target reference from elimination record.',
    };
  }

  const chainIntact =
    hunter.targetId === inheritedTargetId && inheritedTargetStatus === 'ALIVE';

  if (!chainIntact && !forceOverride) {
    return {
      ok: false,
      conflict: true,
      message:
        'Hunter has already tagged or switched past the inherited target. Confirm override to splice safely behind hunter.',
    };
  }

  // If forced override when hunter moved on, splice restored player between hunter and hunter's CURRENT target
  const nextNodeId = chainIntact ? inheritedTargetId : hunter.targetId;
  if (!nextNodeId) {
    return {
      ok: false,
      conflict: true,
      message: 'Hunter has no active target to bridge into.',
    };
  }

  const newAliveCount = aliveCount + 1;
  const newPhase: GamePhase =
    currentPhase === 'FINALE_1V1' && newAliveCount > 2 ? 'SHRINKING_ZONE' : currentPhase;

  return {
    ok: true,
    message: chainIntact
      ? 'Elimination reverted cleanly. Loop restored to Hunter → Target → Inherited.'
      : 'Elimination reverted with splice override behind Hunter.',
    hunterNewTargetId: eliminatedTarget.playerId,
    hunterNewTagsCount: Math.max(0, hunter.tagsCount - 1),
    restoredTargetHunterId: hunter.playerId,
    restoredTargetTargetId: nextNodeId,
    inheritedTargetNewHunterId: eliminatedTarget.playerId,
    newAliveCount,
    newPhase,
  };
}

/**
 * Determines which ALIVE players missed a Blackout Wave check-in deadline.
 */
export function planWaveCloseEscalation(input: {
  alivePlayers: ReadonlyArray<
    Pick<
      PlayerAdminDoc,
      'playerId' | 'lastSectorId' | 'consecutiveMissedWaves' | 'waveExemptUntilWaveNumber'
    >
  >;
  checkedInPlayerIds: ReadonlySet<string>;
  waveNumber: number;
  autoDqAfterMissedWaves?: number;
}): {
  exemptIds: string[];
  checkedInIds: string[];
  exposeOnly: Array<{ playerId: string; lastSectorId: string | null; consecutiveMissedWaves: number }>;
  escalateDq: Array<{ playerId: string; lastSectorId: string | null; consecutiveMissedWaves: number }>;
} {
  const threshold = input.autoDqAfterMissedWaves ?? DEFAULT_AUTO_DQ_MISSED_WAVES;
  const exemptIds: string[] = [];
  const checkedInIds: string[] = [];
  const exposeOnly: Array<{ playerId: string; lastSectorId: string | null; consecutiveMissedWaves: number }> = [];
  const escalateDq: Array<{ playerId: string; lastSectorId: string | null; consecutiveMissedWaves: number }> = [];

  for (const p of input.alivePlayers) {
    if (input.checkedInPlayerIds.has(p.playerId)) {
      checkedInIds.push(p.playerId);
      continue;
    }
    if (p.waveExemptUntilWaveNumber && p.waveExemptUntilWaveNumber >= input.waveNumber) {
      exemptIds.push(p.playerId);
      continue;
    }
    const nextMissed = (p.consecutiveMissedWaves ?? 0) + 1;
    if (threshold > 0 && nextMissed >= threshold) {
      escalateDq.push({
        playerId: p.playerId,
        lastSectorId: p.lastSectorId ?? null,
        consecutiveMissedWaves: nextMissed,
      });
    } else {
      exposeOnly.push({
        playerId: p.playerId,
        lastSectorId: p.lastSectorId ?? null,
        consecutiveMissedWaves: nextMissed,
      });
    }
  }

  return { exemptIds, checkedInIds, exposeOnly, escalateDq };
}

export function planWaveClose(
  alivePlayers: ReadonlyArray<Pick<PlayerAdminDoc, 'playerId' | 'lastSectorId'>>,
  checkedInPlayerIds: ReadonlySet<string>
): Array<{ playerId: string; lastSectorId: string | null }> {
  return alivePlayers
    .filter((p) => !checkedInPlayerIds.has(p.playerId))
    .map((p) => ({
      playerId: p.playerId,
      lastSectorId: p.lastSectorId ?? null,
    }));
}

export interface WinnersResult {
  winnerPlayerId: string | null;
  winnerDisplayName: string | null;
  topHunterPlayerIds: string[];
  topHunterDisplayNames: string[];
  topHunterTags: number;
}

/**
 * Dual win condition:
 *  - Champion: Last ALIVE player; if >1 ALIVE when clock ends, highest tagsCount
 *    among survivors, then earliest lastTagAtMs (tiebreaker).
 *  - Top Hunter: Highest tagsCount across ALL players (even eliminated hunters).
 */
export function computeWinners(
  players: ReadonlyArray<
    Pick<
      PlayerAdminDoc,
      'playerId' | 'displayName' | 'status' | 'tagsCount' | 'lastTagAtMs' | 'ineligibleForTopHunter'
    >
  >
): WinnersResult {
  const alive = players.filter((p) => p.status === 'ALIVE');

  let champion: (typeof players)[number] | null = null;
  if (alive.length === 1) {
    champion = alive[0];
  } else if (alive.length > 1) {
    const sortedSurvivors = [...alive].sort((a, b) => {
      if (b.tagsCount !== a.tagsCount) return b.tagsCount - a.tagsCount;
      const aTime = a.lastTagAtMs ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.lastTagAtMs ?? Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });
    champion = sortedSurvivors[0];
  }

  // Exclude players flagged `ineligibleForTopHunter` from the Top Hunter award
  const topHunterCandidates = players.filter((p) => !p.ineligibleForTopHunter);
  let maxTags = 0;
  for (const p of topHunterCandidates) {
    if (p.tagsCount > maxTags) maxTags = p.tagsCount;
  }

  const topHunters =
    maxTags > 0 ? topHunterCandidates.filter((p) => p.tagsCount === maxTags) : [];

  return {
    winnerPlayerId: champion?.playerId ?? null,
    winnerDisplayName: champion?.displayName ?? null,
    topHunterPlayerIds: topHunters.map((p) => p.playerId),
    topHunterDisplayNames: topHunters.map((p) => p.displayName),
    topHunterTags: maxTags,
  };
}

/**
 * Sanitizes public feed elimination messages strictly according to attributionMode.
 * Prevents chain-reconstruction leaks by never including hunter names while ANONYMIZED/DELAYED.
 */
export function formatPublicEliminationMessage(input: {
  hunterName: string;
  targetName: string;
  sectorName: string | null;
  attributionMode: AttributionMode;
  gameEnded: boolean;
  postGameRevealUnlocked: boolean;
}): string {
  const {
    hunterName,
    targetName,
    sectorName,
    attributionMode,
    gameEnded,
    postGameRevealUnlocked,
  } = input;

  const sectorClause = sectorName ? ` in ${sectorName}` : '';

  const showFull =
    attributionMode === 'FULL' ||
    (attributionMode === 'DELAYED' && gameEnded && postGameRevealUnlocked) ||
    (gameEnded && postGameRevealUnlocked);

  if (showFull) {
    return `${hunterName} eliminated ${targetName}${sectorClause}.`;
  }
  return `${targetName} was eliminated${sectorClause}.`;
}

/**
 * Builds public sanitized Top Hunters leaderboard.
 */
export function buildLeaderboard(
  players: ReadonlyArray<
    Pick<
      PlayerAdminDoc,
      'playerId' | 'badgeNumber' | 'displayName' | 'branch' | 'year' | 'tagsCount' | 'status' | 'lastTagAtMs'
    >
  >,
  showNames: boolean,
  limit = 8
): LeaderboardEntry[] {
  const eligible = players.filter(
    (p) => p.status === 'ALIVE' || p.status === 'ELIMINATED' || p.status === 'DISQUALIFIED'
  );

  const sorted = [...eligible].sort((a, b) => {
    if (b.tagsCount !== a.tagsCount) return b.tagsCount - a.tagsCount;
    if (a.status === 'ALIVE' && b.status !== 'ALIVE') return -1;
    if (b.status === 'ALIVE' && a.status !== 'ALIVE') return 1;
    const aTime = a.lastTagAtMs ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.lastTagAtMs ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  });

  return sorted.slice(0, limit).map((p, idx) => ({
    playerId: showNames ? p.playerId : `unit-${p.badgeNumber}`,
    rank: idx + 1,
    displayLabel: showNames
      ? p.displayName
      : `UNIT-${String(p.badgeNumber).padStart(3, '0')}`,
    branch: p.branch,
    year: p.year,
    tagsCount: p.tagsCount,
    status: p.status === 'ALIVE' ? 'ALIVE' : p.status === 'DISQUALIFIED' ? 'DISQUALIFIED' : 'ELIMINATED',
  }));
}

// ==============================================================================
// BADGE COMPLIANCE, TAMPER REPORTING & STRIKE SYSTEM (Pure Helpers)
// ==============================================================================

export type ComplianceCheckResult =
  | { ok: true }
  | { ok: false; httpStatus: number; code: string; message: string; retryAfterSeconds?: number };

/**
 * Validates whether an authenticated hunter may file a confidential badge report
 * against their server-assigned `hunter.targetId`.
 */
export function validateHunterComplianceReport(input: {
  phase: GamePhase;
  reporter: Pick<
    PlayerAdminDoc,
    'playerId' | 'status' | 'targetId' | 'totalComplianceReportsFiled' | 'complianceReportCooldownUntilMs'
  >;
  target: Pick<PlayerAdminDoc, 'playerId' | 'status'> | null;
  hasExistingOpenReport: boolean;
  nowMs: number;
}): ComplianceCheckResult {
  const { phase, reporter, target, hasExistingOpenReport, nowMs } = input;

  if (!COMPLIANCE_ALLOWED_REPORT_PHASES.has(phase)) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'COMPLIANCE_PHASE_CLOSED',
      message: 'Badge compliance reports are only open during active hunt phases.',
    };
  }

  if (reporter.status !== 'ALIVE') {
    return {
      ok: false,
      httpStatus: 403,
      code: 'REPORTER_NOT_ALIVE',
      message: 'Only active players inside the loop can file target compliance reports.',
    };
  }

  if (!reporter.targetId || !target || target.status !== 'ALIVE') {
    return {
      ok: false,
      httpStatus: 409,
      code: 'NO_ALIVE_TARGET',
      message: 'You do not currently have an active target to report.',
    };
  }

  if (hasExistingOpenReport) {
    return {
      ok: false,
      httpStatus: 429,
      code: 'REPORT_ALREADY_OPEN',
      message: 'You already have an open compliance report under Event Control review.',
    };
  }

  const cooldownUntil = reporter.complianceReportCooldownUntilMs ?? null;
  if (cooldownUntil && cooldownUntil > nowMs) {
    const retryAfterSeconds = Math.max(1, Math.ceil((cooldownUntil - nowMs) / 1000));
    return {
      ok: false,
      httpStatus: 429,
      code: 'REPORT_COOLDOWN_ACTIVE',
      message: `Please wait ${retryAfterSeconds}s before submitting another report.`,
      retryAfterSeconds,
    };
  }

  const filed = reporter.totalComplianceReportsFiled ?? 0;
  if (filed >= COMPLIANCE_MAX_REPORTS_PER_GAME) {
    return {
      ok: false,
      httpStatus: 429,
      code: 'REPORT_LIMIT_REACHED',
      message: `Report limit reached (${COMPLIANCE_MAX_REPORTS_PER_GAME} per game). Speak to a Marshal directly if urgent.`,
    };
  }

  return { ok: true };
}

/**
 * Builds a strictly sanitized warning object safe to mirror into `players_private/{uid}`.
 * INVARIANT: Never includes reporterPlayerId, hunterId, raw hunter note, or reporter sector.
 */
export function buildSanitizedWarning(input: {
  reportId: string;
  strikeNumber: number;
  reason: ComplianceReason;
  adminMessage?: string | null;
  nowMs: number;
}): { adminWarning: ComplianceWarning; privateWarning: PlayerPrivateWarning } {
  const { reportId, strikeNumber, reason, adminMessage, nowMs } = input;
  const reasonLabel = COMPLIANCE_REASON_LABELS[reason];
  const baseMessage =
    adminMessage && adminMessage.trim().length > 0
      ? adminMessage.trim().slice(0, 280)
      : COMPLIANCE_DEFAULT_WARNING_MESSAGES[reason];

  const adminWarning: ComplianceWarning = {
    reportId,
    strikeNumber,
    reasonLabel,
    message: baseMessage,
    issuedAtMs: nowMs,
    requiresAck: true,
    acknowledgedAtMs: null,
  };

  const privateWarning: PlayerPrivateWarning = {
    warningId: reportId,
    strikeNumber,
    reasonLabel,
    message: baseMessage,
    issuedAtMs: nowMs,
    requiresAck: true,
    acknowledgedAtMs: null,
  };

  return { adminWarning, privateWarning };
}

export function applyComplianceWarningToPlayer(input: {
  player: PlayerAdminDoc;
  reportId: string;
  reason: ComplianceReason;
  adminMessage?: string | null;
  issuedByLabel: string;
  nowMs: number;
}): { updatedPlayer: PlayerAdminDoc; strikeNumber: number; privateWarning: PlayerPrivateWarning } {
  const { player, reportId, reason, adminMessage, issuedByLabel, nowMs } = input;
  const nextStrike = (player.badgeStrikes ?? 0) + 1;
  const { adminWarning, privateWarning } = buildSanitizedWarning({
    reportId,
    strikeNumber: nextStrike,
    reason,
    adminMessage,
    nowMs,
  });

  const historyEntry: ComplianceHistoryEntry = {
    reportId,
    type: 'WARNING',
    reason: COMPLIANCE_REASON_LABELS[reason],
    issuedBy: issuedByLabel,
    atMs: nowMs,
    note: adminWarning.message,
  };

  const updatedPlayer: PlayerAdminDoc = {
    ...player,
    badgeStrikes: nextStrike,
    activeWarning: adminWarning,
    complianceHistory: [...(player.complianceHistory ?? []), historyEntry],
    updatedAtMs: nowMs,
  };

  return { updatedPlayer, strikeNumber: nextStrike, privateWarning };
}

export function applyComplianceWarningAck(input: {
  player: PlayerAdminDoc;
  warningId: string;
  nowMs: number;
}):
  | { ok: true; updatedPlayer: PlayerAdminDoc }
  | { ok: false; httpStatus: number; message: string } {
  const { player, warningId, nowMs } = input;
  const active = player.activeWarning ?? null;
  if (!active || active.reportId !== warningId) {
    return {
      ok: false,
      httpStatus: 404,
      message: 'Active compliance warning not found or already superseded.',
    };
  }
  if (active.acknowledgedAtMs) {
    return { ok: true, updatedPlayer: player };
  }

  // NOTE: Acknowledging clears the blocking modal ONLY — badgeStrikes persists!
  const updatedPlayer: PlayerAdminDoc = {
    ...player,
    activeWarning: {
      ...active,
      acknowledgedAtMs: nowMs,
    },
    updatedAtMs: nowMs,
  };
  return { ok: true, updatedPlayer };
}

/**
 * Computes atomic loop rewiring for an Admin-awarded Forfeit Elimination
 * (when the original hunter is still ALIVE and actively hunts the accused cheater).
 */
export function planComplianceForfeitTag(input: {
  phase: GamePhase;
  aliveCount: number;
  hunter: Pick<
    PlayerAdminDoc,
    'playerId' | 'status' | 'targetId' | 'tagsCount'
  > | null;
  accused: Pick<
    PlayerAdminDoc,
    'playerId' | 'status' | 'targetId' | 'hunterId'
  >;
}):
  | {
      ok: true;
      newAliveCount: number;
      newPhase: GamePhase;
      hunterNewTargetId: string | null;
      inheritedTargetNewHunterId: string | null;
      hunterNewTagsCount: number;
      gameEnded: boolean;
      enteredFinale1v1: boolean;
    }
  | { ok: false; httpStatus: number; code: string; message: string } {
  const { phase, aliveCount, hunter, accused } = input;

  if (!TAG_ALLOWED_PHASES.has(phase)) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'HUNT_NOT_ACTIVE',
      message: 'Forfeit tags can only be awarded during an active hunt phase.',
    };
  }

  if (accused.status !== 'ALIVE') {
    return {
      ok: false,
      httpStatus: 409,
      code: 'TARGET_ALREADY_OUT',
      message: 'Target is already eliminated or disqualified — cannot award forfeit tag.',
    };
  }

  if (
    !hunter ||
    hunter.status !== 'ALIVE' ||
    hunter.targetId !== accused.playerId ||
    accused.hunterId !== hunter.playerId
  ) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'HUNTER_NO_LONGER_ASSIGNED',
      message:
        'Hunter is no longer assigned to this target — use Disqualify & Bridge instead.',
    };
  }

  const newAliveCount = Math.max(1, aliveCount - 1);
  const gameEnded = newAliveCount === 1;
  const enteredFinale1v1 = newAliveCount === 2;
  const newPhase: GamePhase = gameEnded
    ? 'ENDED'
    : enteredFinale1v1
      ? 'FINALE_1V1'
      : phase;

  return {
    ok: true,
    newAliveCount,
    newPhase,
    hunterNewTargetId: gameEnded ? null : accused.targetId,
    inheritedTargetNewHunterId: gameEnded ? null : hunter.playerId,
    hunterNewTagsCount: hunter.tagsCount + 1,
    gameEnded,
    enteredFinale1v1,
  };
}

export function planComplianceDismiss(input: {
  reporter: PlayerAdminDoc | null;
  reportId: string;
  flagFalseReport: boolean;
  issuedByLabel: string;
  nowMs: number;
  cooldownMs?: number;
}): PlayerAdminDoc | null {
  const {
    reporter,
    reportId,
    flagFalseReport,
    issuedByLabel,
    nowMs,
    cooldownMs = COMPLIANCE_COOLDOWN_MS,
  } = input;
  if (!reporter) return null;

  const history = [...(reporter.complianceHistory ?? [])];
  if (flagFalseReport) {
    history.push({
      reportId,
      type: 'DISMISSED_FALSE_REPORT',
      reason: 'False / spam compliance report',
      issuedBy: issuedByLabel,
      atMs: nowMs,
    });
  }

  return {
    ...reporter,
    complianceReportCooldownUntilMs: nowMs + cooldownMs,
    complianceHistory: history,
    updatedAtMs: nowMs,
  };
}
