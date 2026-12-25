// ==============================================================================
// BLACKOUT // BADGE COMPLIANCE, TAMPER REPORTING & STRIKE TRANSACTIONS
// All operations run inside Firestore transactions with ALL READS BEFORE WRITES.
// Strict anti-leak invariant: zero reporter/hunter IDs ever reach players_private.
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import {
  COMPLIANCE_MARSHAL_FLAG_PHASES,
  COMPLIANCE_REASON_LABELS,
  COMPLIANCE_REMINDER_BROADCAST,
} from '@/lib/constants';
import {
  applyComplianceWarningAck,
  applyComplianceWarningToPlayer,
  buildLeaderboard,
  computeWinners,
  formatPublicEliminationMessage,
  planComplianceDismiss,
  planComplianceForfeitTag,
  planPlayerRemovalBridge,
  validateHunterComplianceReport,
} from '@/lib/game-engine';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getSectorMap,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import {
  DEFAULT_COMPLIANCE_SETTINGS,
  validateEvidenceUpload,
} from '@/lib/evidence-validator';
import type {
  AnomalyAlertDoc,
  AuditLogDoc,
  ComplianceEvidenceDoc,
  ComplianceEvidencePayload,
  ComplianceHistoryEntry,
  ComplianceReason,
  ComplianceReportDoc,
  ComplianceReportView,
  GameStatePublic,
  PlayerAdminDoc,
  PublicEventDoc,
} from '@/types/game';

export type ServiceResult<T = Record<string, never>> =
  | ({ ok: true } & T)
  | {
      ok: false;
      httpStatus: number;
      code?: string;
      message: string;
      retryAfterSeconds?: number;
    };

/**
 * 1. Creates a confidential hunter report against `hunter.targetId` (server-resolved).
 */
export async function createHunterComplianceReport(input: {
  hunterUid: string;
  hunterPlayerId?: string;
  reason: ComplianceReason;
  sectorId?: string | null;
  note?: string;
  hasOfflineProof?: boolean;
  evidence?: ComplianceEvidencePayload;
}): Promise<ServiceResult<{ reportId: string; message: string }>> {
  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  let hunterId = input.hunterPlayerId;
  if (!hunterId) {
    const hunterQuery = await db
      .collection('players_admin')
      .where('uid', '==', input.hunterUid)
      .limit(1)
      .get();
    if (hunterQuery.empty) {
      return { ok: false, httpStatus: 404, message: 'Player badge not linked to this device.' };
    }
    hunterId = hunterQuery.docs[0].id;
  }

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const gsSnap = await tx.get(gameStateRef());
    if (!gsSnap.exists) {
      return { ok: false, httpStatus: 409, message: 'Game session not initialized.' };
    }
    const gameState = gsSnap.data() as GameStatePublic;

    const reporterRef = db.collection('players_admin').doc(hunterId);
    const reporterSnap = await tx.get(reporterRef);
    const reporter = reporterSnap.data() as PlayerAdminDoc;

    const openSnap = await tx.get(
      db
        .collection('compliance_reports')
        .where('reporterPlayerId', '==', hunterId)
        .where('status', '==', 'OPEN')
        .limit(1)
    );

    const targetRef = reporter.targetId
      ? db.collection('players_admin').doc(reporter.targetId)
      : null;
    const targetSnap = targetRef ? await tx.get(targetRef) : null;
    const target = targetSnap?.exists ? (targetSnap.data() as PlayerAdminDoc) : null;

    // --- VALIDATION ---
    const check = validateHunterComplianceReport({
      phase: gameState.phase,
      reporter,
      target,
      hasExistingOpenReport: !openSnap.empty,
      nowMs,
    });
    if (!check.ok) {
      return check;
    }

    const complianceCfg = {
      ...DEFAULT_COMPLIANCE_SETTINGS,
      ...(gameState.complianceSettings ?? {}),
    };
    let validatedEvidence: ReturnType<typeof validateEvidenceUpload> | null = null;
    let duplicateOfReportId: string | null = null;
    if (input.evidence) {
      validatedEvidence = validateEvidenceUpload({
        evidence: input.evidence,
        settings: complianceCfg,
        actorRole: 'PLAYER',
      });
      if (!validatedEvidence.ok) {
        return {
          ok: false,
          httpStatus: validatedEvidence.httpStatus,
          code: validatedEvidence.code,
          message: validatedEvidence.message,
        };
      }
      const dupSnap = await tx.get(
        db
          .collection('compliance_evidence')
          .where('sha256Hash', '==', validatedEvidence.sha256Hash)
          .limit(1)
      );
      if (!dupSnap.empty) {
        duplicateOfReportId = dupSnap.docs[0].id;
      }
    }

    const safeSectorId =
      input.sectorId && sectorMap.has(input.sectorId) ? input.sectorId : null;
    const reportRef = db.collection('compliance_reports').doc();
    const report: ComplianceReportDoc = {
      id: reportRef.id,
      source: 'HUNTER_REPORT',
      reporterPlayerId: reporter.playerId,
      reporterMarshalId: null,
      accusedPlayerId: target!.playerId,
      accusedDisplayName: target!.displayName,
      hunterWasEliminatedSince: false,
      reason: input.reason,
      severity: input.reason === 'UNAUTHORIZED_TRACKER' ? 'CRITICAL' : 'NORMAL',
      sectorId: safeSectorId,
      note: (input.note || '').trim().slice(0, 280),
      hasOfflineProof: Boolean(input.hasOfflineProof),
      hasEvidencePhoto: Boolean(validatedEvidence?.ok),
      evidenceMimeType: validatedEvidence?.ok ? validatedEvidence.mimeType : null,
      evidenceByteSize: validatedEvidence?.ok ? validatedEvidence.byteSize : null,
      evidenceCaptureSource: validatedEvidence?.ok ? validatedEvidence.captureSource : null,
      evidenceSha256Short: validatedEvidence?.ok ? validatedEvidence.sha256Short : null,
      evidenceDuplicateOfReportId: duplicateOfReportId,
      evidencePurgedAtMs: null,
      phaseAtReport: gameState.phase,
      status: 'OPEN',
      actionBy: null,
      actionNote: null,
      strikeNumberIssued: null,
      isDemo: Boolean(reporter.isDemo || target!.isDemo),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      resolvedAtMs: null,
    };

    // --- WRITE PHASE ---
    tx.set(reportRef, report);
    if (validatedEvidence?.ok) {
      const evDoc: ComplianceEvidenceDoc = {
        reportId: report.id,
        mimeType: validatedEvidence.mimeType,
        imageBase64: validatedEvidence.imageBase64,
        byteSize: validatedEvidence.byteSize,
        width: validatedEvidence.width,
        height: validatedEvidence.height,
        sha256Hash: validatedEvidence.sha256Hash,
        captureSource: validatedEvidence.captureSource,
        uploadedByRole: 'PLAYER',
        uploadedById: reporter.playerId,
        phaseAtUpload: gameState.phase,
        uploadedAtMs: nowMs,
        isDemo: report.isDemo,
      };
      tx.set(db.collection('compliance_evidence').doc(report.id), evDoc);

      if (duplicateOfReportId) {
        const alertRef = db.collection('anomaly_alerts').doc();
        const alert: AnomalyAlertDoc = {
          id: alertRef.id,
          type: 'DUPLICATE_COMPLIANCE_PHOTO',
          severity: 'MEDIUM',
          status: 'OPEN',
          playerIds: [reporter.playerId, target!.playerId],
          playerNames: [reporter.displayName, target!.displayName],
          summary: `Duplicate compliance evidence photo submitted (matches report ${duplicateOfReportId.slice(0, 8)}).`,
          metadata: { reportId: report.id, duplicateOfReportId, sha256Short: validatedEvidence.sha256Short },
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          reviewedBy: null,
          reviewNote: null,
        };
        tx.set(alertRef, alert);
      }
    }
    tx.update(reporterRef, {
      lastComplianceReportAtMs: nowMs,
      totalComplianceReportsFiled: (reporter.totalComplianceReportsFiled ?? 0) + 1,
      updatedAtMs: nowMs,
    });
    if (reporter.uid) {
      tx.set(
        db.collection('players_private').doc(reporter.uid),
        { hasOpenComplianceReport: true, canReportTarget: false, updatedAtMs: nowMs },
        { merge: true }
      );
    }

    const auditRef = db.collection('audit_log').doc();
    const audit: AuditLogDoc = {
      logId: auditRef.id,
      action: 'COMPLIANCE_REPORT_CREATED',
      actorRole: 'PLAYER',
      actorId: reporter.uid || reporter.playerId,
      actorLabel: reporter.displayName,
      subjectPlayerId: reporter.playerId,
      targetPlayerId: target!.playerId,
      metadata: {
        reportId: report.id,
        reason: input.reason,
        sectorId: safeSectorId,
        hasOfflineProof: Boolean(input.hasOfflineProof),
        evidenceAttached: Boolean(validatedEvidence?.ok),
        evidenceByteSize: validatedEvidence?.ok ? validatedEvidence.byteSize : null,
        evidenceCaptureSource: validatedEvidence?.ok ? validatedEvidence.captureSource : null,
        duplicateOfReportId,
      },
      timestampMs: nowMs,
    };
    tx.set(auditRef, audit);

    return {
      ok: true,
      reportId: report.id,
      message: 'Report sent to Event Control — keep distance, do not argue or grab.',
    };
  });
}

/**
 * 2. Marshal/Admin spot-flag for any player spotted violating badge rules.
 *    Optionally issues an immediate Strike 1 warning (or higher for Admin).
 */
export async function createMarshalSpotFlag(input: {
  playerId: string;
  reason: ComplianceReason;
  sectorId?: string | null;
  note?: string;
  issueImmediateWarning?: boolean;
  adminMessage?: string;
  evidence?: ComplianceEvidencePayload;
  allowDemoSynthetic?: boolean;
  actorRole: 'MARSHAL' | 'ADMIN';
  actorId: string;
  actorLabel: string;
}): Promise<ServiceResult<{ reportId: string; strikeNumber: number | null; message: string }>> {
  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const gsSnap = await tx.get(gameStateRef());
    if (!gsSnap.exists) {
      return { ok: false, httpStatus: 409, message: 'Game session not initialized.' };
    }
    const gameState = gsSnap.data() as GameStatePublic;
    if (!COMPLIANCE_MARSHAL_FLAG_PHASES.has(gameState.phase)) {
      return {
        ok: false,
        httpStatus: 409,
        message: 'Spot-flagging is only available during HEAD START or active hunt phases.',
      };
    }

    const accusedRef = db.collection('players_admin').doc(input.playerId);
    const accusedSnap = await tx.get(accusedRef);
    if (!accusedSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Player not found.' };
    }
    const accused = accusedSnap.data() as PlayerAdminDoc;
    if (accused.status !== 'ALIVE' && accused.status !== 'CHECKED_IN') {
      return {
        ok: false,
        httpStatus: 409,
        message: 'Only ALIVE or CHECKED_IN players can be flagged for badge compliance.',
      };
    }

    const currentStrikes = accused.badgeStrikes ?? 0;
    if (input.issueImmediateWarning && input.actorRole === 'MARSHAL' && currentStrikes >= 1) {
      return {
        ok: false,
        httpStatus: 403,
        message: 'Player already has Strike 1. Escalate to Admin for Strike 2 / removal.',
      };
    }

    const complianceCfg = {
      ...DEFAULT_COMPLIANCE_SETTINGS,
      ...(gameState.complianceSettings ?? {}),
    };
    let validatedEvidence: ReturnType<typeof validateEvidenceUpload> | null = null;
    let duplicateOfReportId: string | null = null;
    if (input.evidence) {
      validatedEvidence = validateEvidenceUpload({
        evidence: input.evidence,
        settings: complianceCfg,
        actorRole: input.actorRole,
        allowDemoSynthetic: input.allowDemoSynthetic,
      });
      if (!validatedEvidence.ok) {
        return {
          ok: false,
          httpStatus: validatedEvidence.httpStatus,
          code: validatedEvidence.code,
          message: validatedEvidence.message,
        };
      }
      const dupSnap = await tx.get(
        db
          .collection('compliance_evidence')
          .where('sha256Hash', '==', validatedEvidence.sha256Hash)
          .limit(1)
      );
      if (!dupSnap.empty) {
        duplicateOfReportId = dupSnap.docs[0].id;
      }
    }

    const safeSectorId =
      input.sectorId && sectorMap.has(input.sectorId) ? input.sectorId : null;
    const reportRef = db.collection('compliance_reports').doc();
    let strikeNumber: number | null = null;
    let status: ComplianceReportDoc['status'] = 'OPEN';

    // --- WRITE PHASE ---
    if (input.issueImmediateWarning) {
      const applied = applyComplianceWarningToPlayer({
        player: accused,
        reportId: reportRef.id,
        reason: input.reason,
        adminMessage: input.adminMessage,
        issuedByLabel: input.actorLabel,
        nowMs,
      });
      strikeNumber = applied.strikeNumber;
      status = 'WARNED';
      tx.set(accusedRef, applied.updatedPlayer);
      if (accused.uid) {
        tx.set(
          db.collection('players_private').doc(accused.uid),
          {
            badgeStrikes: applied.strikeNumber,
            activeWarning: applied.privateWarning,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
      }
    }

    const report: ComplianceReportDoc = {
      id: reportRef.id,
      source: 'MARSHAL_SPOT',
      reporterPlayerId: null,
      reporterMarshalId: input.actorRole === 'MARSHAL' ? input.actorId : null,
      accusedPlayerId: accused.playerId,
      accusedDisplayName: accused.displayName,
      hunterWasEliminatedSince: false,
      reason: input.reason,
      severity: input.reason === 'UNAUTHORIZED_TRACKER' ? 'CRITICAL' : 'NORMAL',
      sectorId: safeSectorId,
      note: (input.note || '').trim().slice(0, 280),
      hasOfflineProof: true,
      hasEvidencePhoto: Boolean(validatedEvidence?.ok),
      evidenceMimeType: validatedEvidence?.ok ? validatedEvidence.mimeType : null,
      evidenceByteSize: validatedEvidence?.ok ? validatedEvidence.byteSize : null,
      evidenceCaptureSource: validatedEvidence?.ok ? validatedEvidence.captureSource : null,
      evidenceSha256Short: validatedEvidence?.ok ? validatedEvidence.sha256Short : null,
      evidenceDuplicateOfReportId: duplicateOfReportId,
      evidencePurgedAtMs: null,
      phaseAtReport: gameState.phase,
      status,
      actionBy: input.issueImmediateWarning ? input.actorLabel : null,
      actionNote: input.issueImmediateWarning ? 'Immediate spot warning issued' : null,
      strikeNumberIssued: strikeNumber,
      isDemo: Boolean(accused.isDemo || input.allowDemoSynthetic),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      resolvedAtMs: null,
    };
    tx.set(reportRef, report);

    if (validatedEvidence?.ok) {
      const evDoc: ComplianceEvidenceDoc = {
        reportId: report.id,
        mimeType: validatedEvidence.mimeType,
        imageBase64: validatedEvidence.imageBase64,
        byteSize: validatedEvidence.byteSize,
        width: validatedEvidence.width,
        height: validatedEvidence.height,
        sha256Hash: validatedEvidence.sha256Hash,
        captureSource: validatedEvidence.captureSource,
        uploadedByRole: input.actorRole,
        uploadedById: input.actorId,
        phaseAtUpload: gameState.phase,
        uploadedAtMs: nowMs,
        isDemo: report.isDemo,
      };
      tx.set(db.collection('compliance_evidence').doc(report.id), evDoc);

      if (duplicateOfReportId) {
        const alertRef = db.collection('anomaly_alerts').doc();
        tx.set(alertRef, {
          id: alertRef.id,
          type: 'DUPLICATE_COMPLIANCE_PHOTO',
          severity: 'MEDIUM',
          status: 'OPEN',
          playerIds: [accused.playerId],
          playerNames: [accused.displayName],
          summary: `Duplicate compliance evidence photo submitted (matches report ${duplicateOfReportId.slice(0, 8)}).`,
          metadata: { reportId: report.id, duplicateOfReportId, sha256Short: validatedEvidence.sha256Short },
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          reviewedBy: null,
          reviewNote: null,
        } satisfies AnomalyAlertDoc);
      }
    }

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: input.issueImmediateWarning
        ? 'COMPLIANCE_SPOT_FLAG_WARNED'
        : 'COMPLIANCE_SPOT_FLAG_CREATED',
      actorRole: input.actorRole,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      targetPlayerId: accused.playerId,
      metadata: {
        reportId: report.id,
        reason: input.reason,
        strikeNumber,
        sectorId: safeSectorId,
        evidenceAttached: Boolean(validatedEvidence?.ok),
        evidenceByteSize: validatedEvidence?.ok ? validatedEvidence.byteSize : null,
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      reportId: report.id,
      strikeNumber,
      message: input.issueImmediateWarning
        ? `Spot warning (Strike ${strikeNumber}) sent anonymously to ${accused.displayName}.`
        : `Compliance spot-flag logged for ${accused.displayName}.`,
    };
  });
}

/**
 * 3. Issue official anonymous Compliance Warning (+1 strike) on a report or directly.
 *    Marshal may only issue Strike 1; Admin may issue any strike and optionally broadcast reminder.
 */
export async function issueComplianceWarning(input: {
  reportId?: string | null;
  directPlayerId?: string | null;
  directReason?: ComplianceReason;
  adminMessage?: string;
  actionNote?: string;
  broadcastReminder?: boolean;
  actorRole: 'MARSHAL' | 'ADMIN';
  actorId: string;
  actorLabel: string;
}): Promise<ServiceResult<{ strikeNumber: number; accusedDisplayName: string; message: string }>> {
  const db = getAdminDb();
  const nowMs = Date.now();

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const gsSnap = await tx.get(gameStateRef());
    const gameState = gsSnap.data() as GameStatePublic;

    let report: ComplianceReportDoc | null = null;
    const reportRef = input.reportId
      ? db.collection('compliance_reports').doc(input.reportId)
      : null;

    if (reportRef) {
      const rSnap = await tx.get(reportRef);
      if (!rSnap.exists) {
        return { ok: false, httpStatus: 404, message: 'Compliance report not found.' };
      }
      report = rSnap.data() as ComplianceReportDoc;
      if (
        report.status === 'RESOLVED_DISMISSED' ||
        report.status === 'RESOLVED_DQ' ||
        report.status === 'RESOLVED_FORFEIT_TAG'
      ) {
        return { ok: false, httpStatus: 409, message: 'Compliance report is already resolved.' };
      }
    }

    const accusedId = report ? report.accusedPlayerId : input.directPlayerId;
    if (!accusedId) {
      return { ok: false, httpStatus: 400, message: 'Accused player ID missing.' };
    }

    const accusedRef = db.collection('players_admin').doc(accusedId);
    const accusedSnap = await tx.get(accusedRef);
    if (!accusedSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Player not found.' };
    }
    const accused = accusedSnap.data() as PlayerAdminDoc;

    // Enforce Marshal Strike 1 cap
    const currentStrikes = accused.badgeStrikes ?? 0;
    if (input.actorRole === 'MARSHAL' && currentStrikes >= 1) {
      return {
        ok: false,
        httpStatus: 403,
        message: 'Escalation required: Only Admins may issue Strike 2+ or disqualify players.',
      };
    }

    let reporter: PlayerAdminDoc | null = null;
    const reporterRef = report?.reporterPlayerId
      ? db.collection('players_admin').doc(report.reporterPlayerId)
      : null;
    if (reporterRef) {
      const repSnap = await tx.get(reporterRef);
      if (repSnap.exists) reporter = repSnap.data() as PlayerAdminDoc;
    }

    const effectiveReason: ComplianceReason =
      report?.reason ?? input.directReason ?? 'BACK_QR_REMOVED';
    const effectiveReportId = report?.id ?? db.collection('compliance_reports').doc().id;

    const applied = applyComplianceWarningToPlayer({
      player: accused,
      reportId: effectiveReportId,
      reason: effectiveReason,
      adminMessage: input.adminMessage,
      issuedByLabel: input.actorLabel,
      nowMs,
    });

    // --- WRITE PHASE ---
    tx.set(accusedRef, applied.updatedPlayer);

    // Strictly sanitized mirror to accused's private doc (ZERO reporter data!)
    if (accused.uid) {
      tx.set(
        db.collection('players_private').doc(accused.uid),
        {
          badgeStrikes: applied.strikeNumber,
          activeWarning: applied.privateWarning,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }

    // Clear reporter's open-report lock so they aren't stuck if issue recurs later
    if (reporter?.uid) {
      tx.set(
        db.collection('players_private').doc(reporter.uid),
        { hasOpenComplianceReport: false, updatedAtMs: nowMs },
        { merge: true }
      );
    }

    if (reportRef && report) {
      tx.update(reportRef, {
        status: 'WARNED',
        actionBy: input.actorLabel,
        actionNote: (input.actionNote || '').trim().slice(0, 280) || null,
        strikeNumberIssued: applied.strikeNumber,
        hunterWasEliminatedSince:
          report.source === 'HUNTER_REPORT' && reporter ? reporter.status !== 'ALIVE' : report.hunterWasEliminatedSince,
        updatedAtMs: nowMs,
      });
    } else {
      // Direct admin warning creates a tracked compliance_reports record too
      tx.set(db.collection('compliance_reports').doc(effectiveReportId), {
        id: effectiveReportId,
        source: 'MARSHAL_SPOT',
        reporterPlayerId: null,
        reporterMarshalId: input.actorRole === 'MARSHAL' ? input.actorId : null,
        accusedPlayerId: accused.playerId,
        accusedDisplayName: accused.displayName,
        hunterWasEliminatedSince: false,
        reason: effectiveReason,
        sectorId: accused.lastSectorId ?? null,
        note: (input.actionNote || 'Direct Event Control warning').trim().slice(0, 280),
        hasOfflineProof: false,
        phaseAtReport: gameState.phase,
        status: 'WARNED',
        actionBy: input.actorLabel,
        actionNote: (input.actionNote || '').trim().slice(0, 280) || null,
        strikeNumberIssued: applied.strikeNumber,
        isDemo: Boolean(accused.isDemo),
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        resolvedAtMs: null,
      } satisfies ComplianceReportDoc);
    }

    if (input.broadcastReminder && input.actorRole === 'ADMIN') {
      const evRef = db.collection('public_events').doc();
      tx.set(evRef, {
        id: evRef.id,
        type: 'COMPLIANCE_REMINDER',
        message: COMPLIANCE_REMINDER_BROADCAST,
        attributionState: 'ANONYMIZED',
        timestampMs: nowMs,
      } satisfies PublicEventDoc);
    }

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: 'COMPLIANCE_WARNING_ISSUED',
      actorRole: input.actorRole,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      targetPlayerId: accused.playerId,
      metadata: {
        reportId: effectiveReportId,
        strikeNumber: applied.strikeNumber,
        reason: effectiveReason,
        broadcastReminder: Boolean(input.broadcastReminder && input.actorRole === 'ADMIN'),
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      strikeNumber: applied.strikeNumber,
      accusedDisplayName: accused.displayName,
      message: `Strike ${applied.strikeNumber} warning dispatched anonymously to ${accused.displayName}.`,
    };
  });
}

/**
 * 4. Player acknowledges their blocking Compliance Warning modal.
 *    Clears blocking requirement ONLY — `badgeStrikes` persists!
 */
export async function acknowledgeComplianceWarning(input: {
  uid: string;
  warningId: string;
}): Promise<ServiceResult<{ badgeStrikes: number }>> {
  const db = getAdminDb();
  const nowMs = Date.now();

  const pQuery = await db
    .collection('players_admin')
    .where('uid', '==', input.uid)
    .limit(1)
    .get();
  if (pQuery.empty) {
    return { ok: false, httpStatus: 404, message: 'Player profile not found.' };
  }
  const playerRef = pQuery.docs[0].ref;

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(playerRef);
    const player = snap.data() as PlayerAdminDoc;

    const ack = applyComplianceWarningAck({
      player,
      warningId: input.warningId,
      nowMs,
    });
    if (!ack.ok) {
      return ack;
    }

    tx.set(playerRef, ack.updatedPlayer);
    if (player.uid) {
      tx.set(
        db.collection('players_private').doc(player.uid),
        {
          badgeStrikes: ack.updatedPlayer.badgeStrikes ?? 0,
          activeWarning: ack.updatedPlayer.activeWarning
            ? {
                warningId: ack.updatedPlayer.activeWarning.reportId,
                strikeNumber: ack.updatedPlayer.activeWarning.strikeNumber,
                reasonLabel: ack.updatedPlayer.activeWarning.reasonLabel,
                message: ack.updatedPlayer.activeWarning.message,
                issuedAtMs: ack.updatedPlayer.activeWarning.issuedAtMs,
                requiresAck: ack.updatedPlayer.activeWarning.requiresAck,
                acknowledgedAtMs: ack.updatedPlayer.activeWarning.acknowledgedAtMs,
              }
            : null,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: 'COMPLIANCE_WARNING_ACKED',
      actorRole: 'PLAYER',
      actorId: input.uid,
      actorLabel: player.displayName,
      subjectPlayerId: player.playerId,
      metadata: {
        warningId: input.warningId,
        badgeStrikes: ack.updatedPlayer.badgeStrikes ?? 0,
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      badgeStrikes: ack.updatedPlayer.badgeStrikes ?? 0,
    };
  });
}

/**
 * 5. Admin Disqualify & Bridge Loop for a compliance violation (0 tag points awarded).
 */
export async function resolveComplianceDisqualification(input: {
  reportId: string;
  actionNote?: string;
  broadcastReminder?: boolean;
  actorId: string;
  actorLabel: string;
}): Promise<ServiceResult<{ message: string; gameEnded: boolean }>> {
  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    const gameState = gsSnap.data() as GameStatePublic;

    const reportRef = db.collection('compliance_reports').doc(input.reportId);
    const reportSnap = await tx.get(reportRef);
    if (!reportSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Compliance report not found.' };
    }
    const report = reportSnap.data() as ComplianceReportDoc;
    if (
      report.status === 'RESOLVED_DISMISSED' ||
      report.status === 'RESOLVED_DQ' ||
      report.status === 'RESOLVED_FORFEIT_TAG'
    ) {
      return { ok: false, httpStatus: 409, message: 'Report already resolved.' };
    }

    const accusedRef = db.collection('players_admin').doc(report.accusedPlayerId);
    const accusedSnap = await tx.get(accusedRef);
    if (!accusedSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Accused player not found.' };
    }
    const accused = accusedSnap.data() as PlayerAdminDoc;

    const allSnap = await tx.get(db.collection('players_admin'));
    const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const currentAlive = allPlayers.filter((p) => p.status === 'ALIVE').length;

    let prevDoc: PlayerAdminDoc | null = null;
    let nextDoc: PlayerAdminDoc | null = null;
    const isAlive = accused.status === 'ALIVE';
    const bridge = isAlive
      ? planPlayerRemovalBridge(accused, currentAlive, gameState.phase)
      : null;

    if (bridge?.prevId) {
      const pSnap = await tx.get(db.collection('players_admin').doc(bridge.prevId));
      if (pSnap.exists) prevDoc = pSnap.data() as PlayerAdminDoc;
    }
    if (bridge?.nextId && bridge.nextId !== bridge.prevId) {
      const nSnap = await tx.get(db.collection('players_admin').doc(bridge.nextId));
      if (nSnap.exists) nextDoc = nSnap.data() as PlayerAdminDoc;
    }

    let reporter: PlayerAdminDoc | null = null;
    if (report.reporterPlayerId) {
      const rSnap = await tx.get(db.collection('players_admin').doc(report.reporterPlayerId));
      if (rSnap.exists) reporter = rSnap.data() as PlayerAdminDoc;
    }

    // --- WRITE PHASE ---
    const historyEntry: ComplianceHistoryEntry = {
      reportId: report.id,
      type: 'DQ',
      reason: COMPLIANCE_REASON_LABELS[report.reason],
      issuedBy: input.actorLabel,
      atMs: nowMs,
      note: input.actionNote || 'Badge compliance disqualification',
    };

    const updatedAccused: PlayerAdminDoc = {
      ...accused,
      status: 'DISQUALIFIED',
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      activeWarning: null,
      eliminatedAtMs: nowMs,
      eliminatedById: null,
      eliminatedByName: 'Removed — Badge Compliance Violation',
      eliminationMethod: 'ADMIN_DQ',
      complianceHistory: [...(accused.complianceHistory ?? []), historyEntry],
      updatedAtMs: nowMs,
    };
    tx.set(accusedRef, updatedAccused);

    let updatedPrev: PlayerAdminDoc | null = null;
    let updatedNext: PlayerAdminDoc | null = null;

    if (bridge && prevDoc) {
      updatedPrev = {
        ...prevDoc,
        targetId: bridge.prevNewTargetId,
        hunterId: bridge.gameEnded ? null : prevDoc.hunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedPrev.playerId), updatedPrev);
    }
    if (bridge && nextDoc) {
      updatedNext = {
        ...nextDoc,
        hunterId: bridge.nextNewHunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedNext.playerId), updatedNext);
    }

    const nextAll = allPlayers.map((p) => {
      if (p.playerId === updatedAccused.playerId) return updatedAccused;
      if (updatedPrev && p.playerId === updatedPrev.playerId) return updatedPrev;
      if (updatedNext && p.playerId === updatedNext.playerId) return updatedNext;
      return p;
    });
    const winners = computeWinners(nextAll);
    const leaderboard = buildLeaderboard(nextAll, gameState.showLeaderboardNames, 10);

    const gsPatch: Partial<GameStatePublic> = {
      aliveCount: bridge ? bridge.newAliveCount : currentAlive,
      phase: bridge ? bridge.newPhase : gameState.phase,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      ...(bridge?.gameEnded
        ? {
            gameEndedAtMs: nowMs,
            phaseStartedAtMs: nowMs,
            phaseEndsAtMs: null,
            winnerPlayerId: winners.winnerPlayerId,
            winnerDisplayName: winners.winnerDisplayName,
          }
        : {}),
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    };
    tx.set(gsRef, gsPatch, { merge: true });

    const evRef = db.collection('public_events').doc();
    tx.set(evRef, {
      id: evRef.id,
      type: 'DISQUALIFICATION',
      message: `${accused.displayName} was removed from play — Badge Compliance Violation. Loop bridged.`,
      attributionState: gameState.attributionMode,
      timestampMs: nowMs,
    } satisfies PublicEventDoc);

    if (input.broadcastReminder) {
      const remRef = db.collection('public_events').doc();
      tx.set(remRef, {
        id: remRef.id,
        type: 'COMPLIANCE_REMINDER',
        message: COMPLIANCE_REMINDER_BROADCAST,
        attributionState: 'ANONYMIZED',
        timestampMs: nowMs + 1,
      } satisfies PublicEventDoc);
    }

    const mergedGs = { ...gameState, ...gsPatch } as GameStatePublic;
    if (updatedAccused.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedAccused,
          target: null,
          hunterNameForReveal: null,
          sectorMap,
          gameState: mergedGs,
          nowMs,
        }),
        updatedAccused.uid
      );
    }
    if (updatedPrev?.uid) {
      const prevTargetDoc =
        updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId
          ? updatedNext
          : null;
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedPrev,
          target: prevTargetDoc,
          hunterNameForReveal: null,
          sectorMap,
          gameState: mergedGs,
          nowMs,
        }),
        updatedPrev.uid
      );
    }
    if (reporter?.uid) {
      tx.set(
        db.collection('players_private').doc(reporter.uid),
        { hasOpenComplianceReport: false, updatedAtMs: nowMs },
        { merge: true }
      );
    }

    tx.update(reportRef, {
      status: 'RESOLVED_DQ',
      actionBy: input.actorLabel,
      actionNote: (input.actionNote || 'Disqualified — loop bridged (0 pts)').trim().slice(0, 280),
      updatedAtMs: nowMs,
      resolvedAtMs: nowMs,
    });

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: 'COMPLIANCE_DQ',
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      targetPlayerId: accused.playerId,
      metadata: {
        reportId: report.id,
        reason: report.reason,
        bridged: isAlive,
        gameEnded: Boolean(bridge?.gameEnded),
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      gameEnded: Boolean(bridge?.gameEnded),
      message: `${accused.displayName} disqualified for badge violation. Loop bridged cleanly (0 tag pts).`,
    };
  });
}

/**
 * 6. Admin Forfeit Elimination — awards +1 tag to the reporting hunter if they
 *    are still ALIVE and actively hunting the accused player.
 */
export async function resolveComplianceForfeitTag(input: {
  reportId: string;
  actionNote?: string;
  broadcastReminder?: boolean;
  actorId: string;
  actorLabel: string;
}): Promise<ServiceResult<{ message: string; gameEnded: boolean }>> {
  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    const gameState = gsSnap.data() as GameStatePublic;

    const reportRef = db.collection('compliance_reports').doc(input.reportId);
    const reportSnap = await tx.get(reportRef);
    if (!reportSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Compliance report not found.' };
    }
    const report = reportSnap.data() as ComplianceReportDoc;
    if (
      report.status === 'RESOLVED_DISMISSED' ||
      report.status === 'RESOLVED_DQ' ||
      report.status === 'RESOLVED_FORFEIT_TAG'
    ) {
      return { ok: false, httpStatus: 409, message: 'Report already resolved.' };
    }

    if (!report.reporterPlayerId) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'NO_HUNTER_REPORTER',
        message: 'Spot flags have no reporting hunter — use Disqualify & Bridge instead.',
      };
    }

    const hunterRef = db.collection('players_admin').doc(report.reporterPlayerId);
    const accusedRef = db.collection('players_admin').doc(report.accusedPlayerId);
    const [hunterSnap, accusedSnap, allSnap] = await Promise.all([
      tx.get(hunterRef),
      tx.get(accusedRef),
      tx.get(db.collection('players_admin')),
    ]);

    const hunter = hunterSnap.exists ? (hunterSnap.data() as PlayerAdminDoc) : null;
    if (!accusedSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Accused player not found.' };
    }
    const accused = accusedSnap.data() as PlayerAdminDoc;
    const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const currentAlive = allPlayers.filter((p) => p.status === 'ALIVE').length;

    const inheritedRef =
      accused.targetId && hunter && accused.targetId !== hunter.playerId
        ? db.collection('players_admin').doc(accused.targetId)
        : null;
    const inhSnap = inheritedRef ? await tx.get(inheritedRef) : null;
    const inheritedTarget = inhSnap?.exists ? (inhSnap.data() as PlayerAdminDoc) : null;

    // --- VALIDATION ---
    const plan = planComplianceForfeitTag({
      phase: gameState.phase,
      aliveCount: currentAlive,
      hunter,
      accused,
    });
    if (!plan.ok) {
      return plan;
    }

    const effectiveSectorId =
      report.sectorId && sectorMap.has(report.sectorId)
        ? report.sectorId
        : accused.lastSectorId && sectorMap.has(accused.lastSectorId)
          ? accused.lastSectorId
          : null;
    const effectiveSectorName = effectiveSectorId
      ? sectorMap.get(effectiveSectorId)?.name ?? null
      : null;
    const publicEventRef = db.collection('public_events').doc();

    // --- WRITE PHASE ---
    const updatedHunter: PlayerAdminDoc = {
      ...hunter!,
      targetId: plan.hunterNewTargetId,
      hunterId: plan.gameEnded ? null : hunter!.hunterId,
      tagsCount: plan.hunterNewTagsCount,
      lastTagAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    const historyEntry: ComplianceHistoryEntry = {
      reportId: report.id,
      type: 'FORFEIT_OUT',
      reason: COMPLIANCE_REASON_LABELS[report.reason],
      issuedBy: input.actorLabel,
      atMs: nowMs,
      note: input.actionNote || 'Forfeit elimination for badge compliance violation',
    };
    const updatedAccused: PlayerAdminDoc = {
      ...accused,
      status: 'ELIMINATED',
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      activeWarning: null,
      eliminatedAtMs: nowMs,
      eliminatedById: hunter!.playerId,
      eliminatedByName: hunter!.displayName,
      eliminationMethod: 'ADMIN_FORFEIT_TAG',
      eliminationSectorId: effectiveSectorId,
      eliminationWaveNumber:
        gameState.activeWave?.status === 'ACTIVE' ? gameState.activeWave.waveNumber : null,
      eliminationEventId: publicEventRef.id,
      complianceHistory: [...(accused.complianceHistory ?? []), historyEntry],
      updatedAtMs: nowMs,
    };

    tx.set(hunterRef, updatedHunter);
    tx.set(accusedRef, updatedAccused);

    let updatedInherited: PlayerAdminDoc | null = null;
    if (!plan.gameEnded && inheritedTarget && inheritedRef) {
      updatedInherited = {
        ...inheritedTarget,
        hunterId: hunter!.playerId,
        updatedAtMs: nowMs,
      };
      tx.set(inheritedRef, updatedInherited);
    }

    const nextAll = allPlayers.map((p) => {
      if (p.playerId === updatedHunter.playerId) return updatedHunter;
      if (p.playerId === updatedAccused.playerId) return updatedAccused;
      if (updatedInherited && p.playerId === updatedInherited.playerId) return updatedInherited;
      return p;
    });
    const winners = computeWinners(nextAll);
    const leaderboard = buildLeaderboard(nextAll, gameState.showLeaderboardNames, 10);

    const gsPatch: Partial<GameStatePublic> = {
      phase: plan.newPhase,
      aliveCount: plan.newAliveCount,
      totalEliminations: gameState.totalEliminations + 1,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      lastEventSectorId: effectiveSectorId,
      lastEventAtMs: nowMs,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
      ...(plan.gameEnded
        ? {
            gameEndedAtMs: nowMs,
            phaseStartedAtMs: nowMs,
            phaseEndsAtMs: null,
            winnerPlayerId: winners.winnerPlayerId,
            winnerDisplayName: winners.winnerDisplayName,
          }
        : {}),
    };
    tx.set(gsRef, gsPatch, { merge: true });

    const pubMsg = formatPublicEliminationMessage({
      hunterName: hunter!.displayName,
      targetName: accused.displayName,
      sectorName: effectiveSectorName,
      attributionMode: gameState.attributionMode,
      gameEnded: plan.gameEnded,
      postGameRevealUnlocked: gameState.postGameRevealUnlocked,
    });
    tx.set(publicEventRef, {
      id: publicEventRef.id,
      type: 'ELIMINATION',
      message: pubMsg,
      sectorId: effectiveSectorId,
      sectorName: effectiveSectorName,
      attributionState: gameState.attributionMode,
      revealEligible: true,
      timestampMs: nowMs,
    } satisfies PublicEventDoc);

    if (input.broadcastReminder) {
      const remRef = db.collection('public_events').doc();
      tx.set(remRef, {
        id: remRef.id,
        type: 'COMPLIANCE_REMINDER',
        message: COMPLIANCE_REMINDER_BROADCAST,
        attributionState: 'ANONYMIZED',
        timestampMs: nowMs + 1,
      } satisfies PublicEventDoc);
    }

    const mergedGs = { ...gameState, ...gsPatch } as GameStatePublic;
    if (updatedHunter.uid) {
      writePrivatePlayerInTx(
        tx,
        {
          ...composePlayerPrivateDoc({
            player: updatedHunter,
            target: plan.gameEnded ? null : updatedInherited,
            hunterNameForReveal: null,
            sectorMap,
            gameState: mergedGs,
            nowMs,
          }),
          hasOpenComplianceReport: false,
        },
        updatedHunter.uid
      );
    }
    if (updatedAccused.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedAccused,
          target: null,
          hunterNameForReveal: plan.gameEnded ? updatedHunter.displayName : null,
          sectorMap,
          gameState: mergedGs,
          nowMs,
        }),
        updatedAccused.uid
      );
    }

    tx.update(reportRef, {
      status: 'RESOLVED_FORFEIT_TAG',
      actionBy: input.actorLabel,
      actionNote: (input.actionNote || 'Forfeit elimination awarded to hunter').trim().slice(0, 280),
      updatedAtMs: nowMs,
      resolvedAtMs: nowMs,
    });

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: 'ELIMINATION',
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      subjectPlayerId: hunter!.playerId,
      targetPlayerId: accused.playerId,
      publicEventId: publicEventRef.id,
      metadata: {
        reportId: report.id,
        hunterName: hunter!.displayName,
        targetName: accused.displayName,
        inheritedTargetId: accused.targetId,
        method: 'ADMIN_FORFEIT_TAG',
        reason: report.reason,
        gameEnded: plan.gameEnded,
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      gameEnded: plan.gameEnded,
      message: `Forfeit elimination awarded to ${hunter!.displayName} (+1 tag). ${accused.displayName} marked eliminated.`,
    };
  });
}

/**
 * 7. Dismiss compliance report, enforce 5-minute cooldown on hunter reporter,
 *    and optionally record a false/spam report warning on the reporter.
 */
export async function dismissComplianceReport(input: {
  reportId: string;
  actionNote?: string;
  flagFalseReport?: boolean;
  actorId: string;
  actorLabel: string;
}): Promise<ServiceResult<{ message: string }>> {
  const db = getAdminDb();
  const nowMs = Date.now();

  return db.runTransaction(async (tx) => {
    // --- READ PHASE ---
    const reportRef = db.collection('compliance_reports').doc(input.reportId);
    const reportSnap = await tx.get(reportRef);
    if (!reportSnap.exists) {
      return { ok: false, httpStatus: 404, message: 'Compliance report not found.' };
    }
    const report = reportSnap.data() as ComplianceReportDoc;
    if (
      report.status === 'RESOLVED_DISMISSED' ||
      report.status === 'RESOLVED_DQ' ||
      report.status === 'RESOLVED_FORFEIT_TAG'
    ) {
      return { ok: false, httpStatus: 409, message: 'Report already resolved.' };
    }

    const reporterRef = report.reporterPlayerId
      ? db.collection('players_admin').doc(report.reporterPlayerId)
      : null;
    const reporterSnap = reporterRef ? await tx.get(reporterRef) : null;
    const reporter = reporterSnap?.exists ? (reporterSnap.data() as PlayerAdminDoc) : null;

    const updatedReporter = planComplianceDismiss({
      reporter,
      reportId: report.id,
      flagFalseReport: Boolean(input.flagFalseReport),
      issuedByLabel: input.actorLabel,
      nowMs,
    });

    // --- WRITE PHASE ---
    if (reporterRef && updatedReporter) {
      tx.set(reporterRef, updatedReporter);
      if (updatedReporter.uid) {
        tx.set(
          db.collection('players_private').doc(updatedReporter.uid),
          {
            hasOpenComplianceReport: false,
            canReportTarget: false,
            complianceReportCooldownUntilMs:
              updatedReporter.complianceReportCooldownUntilMs ?? null,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
      }
    }

    tx.update(reportRef, {
      status: 'RESOLVED_DISMISSED',
      actionBy: input.actorLabel,
      actionNote: (input.actionNote || 'Dismissed after review').trim().slice(0, 280),
      updatedAtMs: nowMs,
      resolvedAtMs: nowMs,
    });

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: input.flagFalseReport
        ? 'FALSE_REPORT_WARNING'
        : 'COMPLIANCE_REPORT_DISMISSED',
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      subjectPlayerId: report.reporterPlayerId,
      targetPlayerId: report.accusedPlayerId,
      metadata: {
        reportId: report.id,
        flagFalseReport: Boolean(input.flagFalseReport),
        actionNote: input.actionNote || null,
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    return {
      ok: true,
      message: input.flagFalseReport
        ? 'Report dismissed and reporter flagged for false/spam report.'
        : 'Compliance report dismissed (5-minute cooldown applied to reporter).',
    };
  });
}

/**
 * Helper to enrich `compliance_reports` into role-appropriate queue views.
 * Strictly strips `reporter` when `includeReporter` is false (Marshal endpoint).
 */
export async function listComplianceReportViews(options: {
  includeReporter: boolean;
  statuses?: ComplianceReportDoc['status'][];
}): Promise<ComplianceReportView[]> {
  const db = getAdminDb();
  const [reportsSnap, playersSnap, sectorMap] = await Promise.all([
    db.collection('compliance_reports').orderBy('createdAtMs', 'desc').limit(150).get(),
    db.collection('players_admin').get(),
    getSectorMap(),
  ]);

  const byId = new Map<string, PlayerAdminDoc>();
  for (const d of playersSnap.docs) {
    byId.set(d.id, d.data() as PlayerAdminDoc);
  }

  const views: ComplianceReportView[] = [];
  for (const d of reportsSnap.docs) {
    const r = d.data() as ComplianceReportDoc;
    if (options.statuses && options.statuses.length > 0 && !options.statuses.includes(r.status)) {
      continue;
    }

    const accused = byId.get(r.accusedPlayerId);
    const reporter = r.reporterPlayerId ? byId.get(r.reporterPlayerId) : null;
    const hunterEliminatedNow =
      r.source === 'HUNTER_REPORT' && reporter ? reporter.status !== 'ALIVE' : r.hunterWasEliminatedSince;

    views.push({
      id: r.id,
      source: r.source,
      reason: r.reason,
      reasonLabel: COMPLIANCE_REASON_LABELS[r.reason],
      severity: r.reason === 'UNAUTHORIZED_TRACKER' ? 'CRITICAL' : r.severity ?? 'NORMAL',
      sectorId: r.sectorId,
      sectorName: r.sectorId ? sectorMap.get(r.sectorId)?.name ?? null : null,
      note: r.note,
      hasOfflineProof: r.hasOfflineProof,
      hasEvidencePhoto: Boolean(r.hasEvidencePhoto),
      evidenceMimeType: r.evidenceMimeType ?? null,
      evidenceByteSize: r.evidenceByteSize ?? null,
      evidenceCaptureSource: r.evidenceCaptureSource ?? null,
      evidenceSha256Short: options.includeReporter ? r.evidenceSha256Short ?? null : null,
      evidenceDuplicateOfReportId: options.includeReporter
        ? r.evidenceDuplicateOfReportId ?? null
        : null,
      evidencePurgedAtMs: r.evidencePurgedAtMs ?? null,
      phaseAtReport: r.phaseAtReport,
      status: r.status,
      actionBy: r.actionBy,
      actionNote: r.actionNote,
      strikeNumberIssued: r.strikeNumberIssued,
      hunterWasEliminatedSince: hunterEliminatedNow,
      createdAtMs: r.createdAtMs,
      updatedAtMs: r.updatedAtMs,
      resolvedAtMs: r.resolvedAtMs,
      accused: {
        playerId: r.accusedPlayerId,
        badgeNumber: accused?.badgeNumber ?? 0,
        displayName: accused?.displayName ?? r.accusedDisplayName,
        branch: accused?.branch ?? '—',
        year: accused?.year ?? '—',
        status: accused?.status ?? 'ELIMINATED',
        badgeStrikes: accused?.badgeStrikes ?? 0,
        activeWarningAcked: accused?.activeWarning
          ? Boolean(accused.activeWarning.acknowledgedAtMs)
          : null,
        isDemo: Boolean(accused?.isDemo ?? r.isDemo),
      },
      ...(options.includeReporter
        ? {
            reporter: {
              playerId: r.reporterPlayerId,
              displayName: reporter?.displayName ?? null,
              marshalId: r.reporterMarshalId,
              status: reporter?.status ?? null,
              stillHuntsAccused: Boolean(
                reporter &&
                  accused &&
                  reporter.status === 'ALIVE' &&
                  accused.status === 'ALIVE' &&
                  reporter.targetId === accused.playerId &&
                  accused.hunterId === reporter.playerId
              ),
            },
          }
        : {}),
    });
  }

  return views;
}
