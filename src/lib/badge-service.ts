// ==============================================================================
// BLACKOUT // ATOMIC BADGE REPLACEMENT & REVOCATION SERVICE
// Generates brand-new 128-bit qrToken + non-colliding backupCode, moves old
// hashes into `revokedTokenHashes[]`, increments `badgeVersion`.
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import {
  formatPublicCode,
  generateBackupCode,
  generateQrToken,
  hashBackupCode,
  hashRevokedToken,
} from '@/lib/game-engine';
import { buildClaimQrPayload, buildTagQrPayload } from '@/lib/qr-utils';
import type { AuditLogDoc, PlayerAdminDoc, PrintableBadgeRecord } from '@/types/game';

export async function reissuePlayerBadge(input: {
  playerId: string;
  reason: 'LOST' | 'DAMAGED' | 'SUSPECTED_SWAP' | 'UNREADABLE_REPRINT';
  note?: string;
  actorRole: 'MARSHAL' | 'ADMIN';
  actorId: string;
  actorLabel: string;
}): Promise<
  | { ok: true; badge: PrintableBadgeRecord; message: string }
  | { ok: false; httpStatus: number; message: string }
> {
  const db = getAdminDb();
  const nowMs = Date.now();

  const existingSnap = await db.collection('players_admin').get();
  const existingBackupCodes = new Set<string>();
  for (const d of existingSnap.docs) {
    const p = d.data() as PlayerAdminDoc;
    existingBackupCodes.add(p.backupCode);
  }

  return db.runTransaction(async (tx) => {
    const ref = db.collection('players_admin').doc(input.playerId);
    const snap = await tx.get(ref);
    if (!snap.exists) {
      return { ok: false, httpStatus: 404, message: 'Player not found.' };
    }
    const player = snap.data() as PlayerAdminDoc;

    const newQrToken = generateQrToken();
    const newBackupCode = generateBackupCode(existingBackupCodes);
    const newBackupCodeHash = hashBackupCode(newBackupCode);
    const nextVersion = (player.badgeVersion ?? 1) + 1;

    // Move old qrToken and backupCode hashes into capped revokedTokenHashes[]
    const prevHashes = player.revokedTokenHashes ?? [];
    const nextRevoked = [
      hashRevokedToken(player.qrToken),
      hashRevokedToken(player.backupCode),
      ...prevHashes,
    ].slice(0, 20);

    const publicCode = player.publicCode || formatPublicCode(player.badgeNumber);

    tx.update(ref, {
      qrToken: newQrToken,
      backupCode: newBackupCode,
      backupCodeHash: newBackupCodeHash,
      revokedTokenHashes: nextRevoked,
      badgeVersion: nextVersion,
      publicCode,
      badgeUnreadableNeedsReprint: false,
      updatedAtMs: nowMs,
    });

    const auditRef = db.collection('audit_log').doc();
    tx.set(auditRef, {
      logId: auditRef.id,
      action: 'BADGE_REISSUED',
      actorRole: input.actorRole,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      subjectPlayerId: player.playerId,
      metadata: {
        playerName: player.displayName,
        publicCode,
        badgeVersion: nextVersion,
        reason: input.reason,
        note: input.note ?? null,
      },
      timestampMs: nowMs,
    } satisfies AuditLogDoc);

    const badge: PrintableBadgeRecord = {
      playerId: player.playerId,
      badgeNumber: player.badgeNumber,
      publicCode,
      badgeVersion: nextVersion,
      displayName: player.displayName,
      rollOrRegNo: player.rollOrRegNo,
      branch: player.branch,
      year: player.year,
      joinCode: player.joinCode,
      qrToken: newQrToken,
      backupCode: newBackupCode,
      claimQrPayload: buildClaimQrPayload(player.joinCode),
      tagQrPayload: buildTagQrPayload(newQrToken),
      isDemo: player.isDemo,
    };

    return {
      ok: true,
      badge,
      message: `Badge ${publicCode} reissued (v${nextVersion}). Old QR & backup code permanently revoked.`,
    };
  });
}
