import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { ensureDefaultSectorsAndCheckpoints, getOrInitGameState } from '@/lib/server-game';
import { formatPublicCode } from '@/lib/game-engine';
import type {
  AdminLoopNode,
  AdminPlayerRow,
  AuditLogDoc,
  CheckpointDoc,
  DisputeDoc,
  PlayerAdminDoc,
  WaveDoc,
} from '@/types/game';

/**
 * Aggregated Admin Control Tower payload (strictly authenticated Admin only).
 * Returns secret cycle graph (`loopNodes`), players list, open disputes,
 * checkpoints, waves, and recent immutable audit log.
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();

  try {
    const [gameState, sectors, playersSnap, disputesSnap, complianceSnap, anomalySnap, wavesSnap, chkSnap, auditSnap] =
      await Promise.all([
        getOrInitGameState(),
        ensureDefaultSectorsAndCheckpoints(),
        db.collection('players_admin').orderBy('badgeNumber', 'asc').get(),
        db.collection('disputes').orderBy('createdAtMs', 'desc').limit(100).get(),
        db.collection('compliance_reports').where('status', '==', 'OPEN').get(),
        db.collection('anomaly_alerts').where('status', '==', 'OPEN').get(),
        db.collection('waves').orderBy('waveNumber', 'desc').limit(20).get(),
        db.collection('checkpoints').orderBy('sectorId', 'asc').get(),
        db.collection('audit_log').orderBy('timestampMs', 'desc').limit(150).get(),
      ]);

    const playersRaw = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);

    const players: AdminPlayerRow[] = playersRaw.map((p) => ({
      playerId: p.playerId,
      badgeNumber: p.badgeNumber,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      badgeVersion: p.badgeVersion ?? 1,
      badgeUnreadableNeedsReprint: Boolean(p.badgeUnreadableNeedsReprint),
      deviceResetCount: p.deviceResetCount ?? 0,
      ineligibleForTopHunter: Boolean(p.ineligibleForTopHunter),
      eligibilityNote: p.eligibilityNote ?? null,
      consecutiveMissedWaves: p.consecutiveMissedWaves ?? 0,
      waveExemptUntilWaveNumber: p.waveExemptUntilWaveNumber ?? null,
      autoDqPending: Boolean(p.autoDqPending && p.status === 'ALIVE'),
      displayName: p.displayName,
      rollOrRegNo: p.rollOrRegNo,
      branch: p.branch,
      year: p.year,
      joinCode: p.joinCode,
      status: p.status,
      claimed: Boolean(p.uid),
      rulesAccepted: Boolean(p.rulesAcceptedAtMs),
      tagsCount: p.tagsCount,
      isPingExposed: p.isPingExposed,
      lastSectorId: p.lastSectorId,
      lastCheckInWaveNumber: p.lastCheckInWaveNumber,
      eliminatedAtMs: p.eliminatedAtMs,
      eliminatedByName: p.eliminatedByName,
      eliminationMethod: p.eliminationMethod,
      codeLockoutUntilMs: p.codeLockoutUntilMs,
      badgeStrikes: p.badgeStrikes ?? 0,
      hasActiveWarning: Boolean(p.activeWarning),
      activeWarningAcked: p.activeWarning ? Boolean(p.activeWarning.acknowledgedAtMs) : null,
      livenessState: p.livenessState ?? 'ONLINE_ACTIVE',
      gpsOffExpiresAtMs: p.gpsOffExpiresAtMs ?? null,
      livenessExemptUntilMs: p.livenessExemptUntilMs ?? null,
      livenessExemptReason: p.livenessExemptReason ?? null,
      pendingLivenessReview: Boolean(p.pendingLivenessReview),
      pendingLivenessReason: p.pendingLivenessReason ?? null,
      isDemo: p.isDemo,
    }));

    const loopNodes: AdminLoopNode[] = playersRaw
      .filter((p) => p.status === 'ALIVE')
      .map((p) => ({
        playerId: p.playerId,
        badgeNumber: p.badgeNumber,
        displayName: p.displayName,
        branch: p.branch,
        year: p.year,
        status: p.status,
        targetId: p.targetId,
        hunterId: p.hunterId,
        tagsCount: p.tagsCount,
        isPingExposed: p.isPingExposed,
        lastSectorId: p.lastSectorId,
        lastCheckInWaveNumber: p.lastCheckInWaveNumber,
        isDemo: p.isDemo,
      }));

    return NextResponse.json({
      ok: true,
      gameState: { ...gameState, serverTimeMs: Date.now() },
      sectors,
      players,
      loopNodes,
      disputes: disputesSnap.docs.map((d) => d.data() as DisputeDoc),
      openComplianceCount: complianceSnap.size,
      openAnomaliesCount: anomalySnap.size,
      waves: wavesSnap.docs.map((d) => d.data() as WaveDoc),
      checkpoints: chkSnap.docs.map((d) => d.data() as CheckpointDoc),
      auditLogs: auditSnap.docs.map((d) => d.data() as AuditLogDoc),
    });
  } catch (err) {
    console.error('[api/admin/overview]', err);
    return NextResponse.json({ error: 'Failed to load admin overview.' }, { status: 500 });
  }
}
