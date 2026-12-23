// ==============================================================================
// BLACKOUT // KILL-FARMING, COLLUSION & SECURITY ANOMALY DETECTOR
// Writes alerts to server-only `anomaly_alerts/{alertId}`.
// Never auto-punishes on IP alone (campus Wi-Fi NAT shares IPs!).
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import type {
  AnomalyAlertDoc,
  AnomalyAlertType,
  AnomalySeverity,
  AuditLogDoc,
} from '@/types/game';

export interface AnomalyDraft {
  type: AnomalyAlertType;
  severity: AnomalySeverity;
  summary: string;
  playerIds: string[];
  playerNames: string[];
  sectorId?: string | null;
  softHintOnly?: boolean;
  metadata: Record<string, unknown>;
}

/**
 * Pure tag-velocity & collusion heuristics (unit-testable).
 */
export function evaluateTagAnomalies(input: {
  hunterId: string;
  hunterName: string;
  targetId: string;
  targetName: string;
  sectorId: string | null;
  hunterLastIpHash?: string | null;
  targetLastIpHash?: string | null;
  gameStartedAtMs?: number | null;
  nowMs: number;
  recentHunterElimLogs: Array<{
    timestampMs: number;
    sectorId?: string | null;
  }>;
}): AnomalyDraft[] {
  const alerts: AnomalyDraft[] = [];
  const {
    hunterId,
    hunterName,
    targetId,
    targetName,
    sectorId,
    hunterLastIpHash,
    targetLastIpHash,
    gameStartedAtMs,
    nowMs,
    recentHunterElimLogs,
  } = input;

  // 1. RAPID_TAG_BURST: >= 2 tags within 180 seconds
  const tagsIn180s = recentHunterElimLogs.filter((l) => nowMs - l.timestampMs <= 180_000).length + 1;
  if (tagsIn180s >= 2) {
    alerts.push({
      type: 'RAPID_TAG_BURST',
      severity: 'HIGH',
      summary: `${hunterName} scored ${tagsIn180s} tags within 3 minutes.`,
      playerIds: [hunterId, targetId],
      playerNames: [hunterName, targetName],
      sectorId,
      metadata: { tagsIn180s, windowSeconds: 180 },
    });
  }

  // 2. SECTOR_CLUSTER: >= 3 tags by same hunter in same sector within 5 min
  if (sectorId) {
    const clusterCount =
      recentHunterElimLogs.filter(
        (l) => nowMs - l.timestampMs <= 300_000 && l.sectorId === sectorId
      ).length + 1;
    if (clusterCount >= 3) {
      alerts.push({
        type: 'SECTOR_CLUSTER',
        severity: 'MEDIUM',
        summary: `${hunterName} recorded ${clusterCount} eliminations in the same sector within 5 minutes.`,
        playerIds: [hunterId],
        playerNames: [hunterName],
        sectorId,
        metadata: { clusterCount, windowSeconds: 300 },
      });
    }
  }

  // 3. INSTANT_POST_UNLOCK_TAG: < 20s after OPEN_HUNT starts
  if (gameStartedAtMs && nowMs - gameStartedAtMs >= 0 && nowMs - gameStartedAtMs < 20_000) {
    alerts.push({
      type: 'INSTANT_POST_UNLOCK_TAG',
      severity: 'HIGH',
      summary: `${hunterName} eliminated ${targetName} ${Math.round((nowMs - gameStartedAtMs) / 1000)}s after hunt unlock.`,
      playerIds: [hunterId, targetId],
      playerNames: [hunterName, targetName],
      sectorId,
      metadata: { secondsAfterStart: Math.round((nowMs - gameStartedAtMs) / 1000) },
    });
  }

  // 4. SHARED_NETWORK_PATTERN: soft hint only (campus Wi-Fi NAT!)
  if (hunterLastIpHash && targetLastIpHash && hunterLastIpHash === targetLastIpHash) {
    alerts.push({
      type: 'SHARED_NETWORK_PATTERN',
      severity: 'LOW',
      summary: `${hunterName} and ${targetName} shared the same hashed network IP (soft review hint — may be campus Wi-Fi NAT).`,
      playerIds: [hunterId, targetId],
      playerNames: [hunterName, targetName],
      sectorId,
      softHintOnly: true,
      metadata: { note: 'Do not auto-punish on IP match alone.' },
    });
  }

  return alerts;
}

export async function recordAnomalyAlert(draft: AnomalyDraft, nowMs = Date.now()): Promise<string> {
  const ref = getAdminDb().collection('anomaly_alerts').doc();
  const doc: AnomalyAlertDoc = {
    id: ref.id,
    ...draft,
    status: 'OPEN',
    reviewedBy: null,
    reviewNote: null,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
  await ref.set(doc);
  return ref.id;
}

/**
 * Non-blocking follow-up check run after a verified tag commits.
 */
export async function detectAndPersistTagAnomalies(input: {
  hunterId: string;
  hunterName: string;
  targetId: string;
  targetName: string;
  sectorId: string | null;
  hunterLastIpHash?: string | null;
  targetLastIpHash?: string | null;
  gameStartedAtMs?: number | null;
  nowMs?: number;
}): Promise<void> {
  try {
    const db = getAdminDb();
    const nowMs = input.nowMs ?? Date.now();
    const logsSnap = await db
      .collection('audit_log')
      .where('subjectPlayerId', '==', input.hunterId)
      .where('action', '==', 'ELIMINATION')
      .orderBy('timestampMs', 'desc')
      .limit(10)
      .get();

    const recentHunterElimLogs = logsSnap.docs
      .map((d) => d.data() as AuditLogDoc)
      .filter((l) => l.targetPlayerId !== input.targetId && nowMs - l.timestampMs <= 300_000)
      .map((l) => ({
        timestampMs: l.timestampMs,
        sectorId: typeof l.metadata?.sectorId === 'string' ? l.metadata.sectorId : null,
      }));

    const drafts = evaluateTagAnomalies({
      ...input,
      nowMs,
      recentHunterElimLogs,
    });

    if (drafts.length === 0) return;
    const batch = db.batch();
    for (const draft of drafts) {
      const ref = db.collection('anomaly_alerts').doc();
      batch.set(ref, {
        id: ref.id,
        ...draft,
        status: 'OPEN',
        reviewedBy: null,
        reviewNote: null,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      } satisfies AnomalyAlertDoc);
    }
    await batch.commit();
  } catch (err) {
    console.error('[anomaly-detector]', err instanceof Error ? err.message : 'failed');
  }
}
