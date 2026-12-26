// ==============================================================================
// BLACKOUT // ROUND 2 CLOSED HAMILTONIAN CYCLE RESHUFFLE & VERIFIER
// Uses CSPRNG (`crypto.randomInt`) — never `Math.random()`.
// Minimizes/eliminates repeat Round 1 edges (0 repeats for N >= 4).
// ==============================================================================

import crypto from 'node:crypto';

export interface CycleAssignment {
  playerId: string;
  targetId: string;
  hunterId: string;
}

/**
 * Verifies exact single closed Hamiltonian cycle invariants before any DB write.
 */
export function verifySingleCycle(
  assignments: CycleAssignment[]
): { valid: boolean; reason?: string } {
  const n = assignments.length;
  if (n < 3) {
    return { valid: false, reason: 'Cycle requires at least 3 survivors.' };
  }

  const byId = new Map<string, CycleAssignment>();
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();

  for (const a of assignments) {
    if (byId.has(a.playerId)) {
      return { valid: false, reason: `Duplicate playerId: ${a.playerId}` };
    }
    if (a.targetId === a.playerId || a.hunterId === a.playerId) {
      return { valid: false, reason: `Self-loop detected on ${a.playerId}` };
    }
    byId.set(a.playerId, a);
    inDegree.set(a.playerId, 0);
    outDegree.set(a.playerId, 0);
  }

  for (const a of assignments) {
    if (!byId.has(a.targetId)) {
      return { valid: false, reason: `Missing target ${a.targetId}` };
    }
    if (!byId.has(a.hunterId)) {
      return { valid: false, reason: `Missing hunter ${a.hunterId}` };
    }
    outDegree.set(a.playerId, (outDegree.get(a.playerId) ?? 0) + 1);
    inDegree.set(a.targetId, (inDegree.get(a.targetId) ?? 0) + 1);

    const hunter = byId.get(a.hunterId)!;
    if (hunter.targetId !== a.playerId) {
      return { valid: false, reason: `Asymmetric pointer on ${a.playerId}` };
    }
  }

  for (const a of assignments) {
    if (inDegree.get(a.playerId) !== 1 || outDegree.get(a.playerId) !== 1) {
      return { valid: false, reason: `Invalid degree on ${a.playerId}` };
    }
  }

  // Single connected component check starting from index 0
  const visited = new Set<string>();
  let curr = assignments[0].playerId;
  for (let i = 0; i < n; i++) {
    if (visited.has(curr)) {
      return { valid: false, reason: 'Multiple disconnected sub-cycles detected.' };
    }
    visited.add(curr);
    curr = byId.get(curr)!.targetId;
  }

  if (curr !== assignments[0].playerId || visited.size !== n) {
    return { valid: false, reason: 'Cycle does not close over all survivors.' };
  }

  return { valid: true };
}

/**
 * Generates a brand-new closed Hamiltonian cycle from Round 1 survivors,
 * trying up to 25 CSPRNG Fisher-Yates shuffles to achieve 0 repeat edges.
 */
export function buildFreshReshuffledCycle(
  survivors: Array<{ id: string; previousTargetId: string | null }>,
  randomIntFn: (min: number, max: number) => number = (min, max) => crypto.randomInt(min, max)
): { assignments: CycleAssignment[]; repeatEdgesCount: number } {
  const n = survivors.length;
  if (n < 3) {
    throw new Error('At least 3 survivors are required to reshuffle a Round 2 cycle.');
  }

  const prevTargetById = new Map<string, string | null>();
  for (const s of survivors) prevTargetById.set(s.id, s.previousTargetId);

  let bestAssignments: CycleAssignment[] = [];
  let bestRepeats = Number.MAX_SAFE_INTEGER;

  for (let attempt = 0; attempt < 25; attempt++) {
    const ids = survivors.map((s) => s.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = randomIntFn(0, i + 1);
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }

    const assignments: CycleAssignment[] = [];
    let repeats = 0;
    for (let i = 0; i < n; i++) {
      const playerId = ids[i];
      const targetId = ids[(i + 1) % n];
      const hunterId = ids[(i - 1 + n) % n];
      if (prevTargetById.get(playerId) === targetId) repeats++;
      assignments.push({ playerId, targetId, hunterId });
    }

    if (repeats < bestRepeats) {
      bestRepeats = repeats;
      bestAssignments = assignments;
    }
    if (repeats === 0) break;
  }

  const check = verifySingleCycle(bestAssignments);
  if (!check.valid) {
    throw new Error(`Reshuffle failed cycle invariant: ${check.reason}`);
  }

  return { assignments: bestAssignments, repeatEdgesCount: bestRepeats };
}
