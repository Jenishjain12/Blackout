import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { buildCheckpointQrPayload, buildClaimQrPayload, buildTagQrPayload } from '@/lib/qr-utils';
import { formatPublicCode } from '@/lib/game-engine';
import { ensureDefaultSectorsAndCheckpoints } from '@/lib/server-game';
import type { CheckpointDoc, PlayerAdminDoc, PrintableBadgeRecord } from '@/types/game';

/**
 * Exports full printable badge secrets (qrToken, backupCode, joinCode)
 * and outdoor checkpoint QR poster tokens strictly to authenticated Admins.
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  await ensureDefaultSectorsAndCheckpoints();

  const [playersSnap, chkSnap] = await Promise.all([
    db.collection('players_admin').orderBy('badgeNumber', 'asc').get(),
    db.collection('checkpoints').orderBy('sectorId', 'asc').get(),
  ]);

  const badges: PrintableBadgeRecord[] = playersSnap.docs.map((d) => {
    const p = d.data() as PlayerAdminDoc;
    return {
      playerId: p.playerId,
      badgeNumber: p.badgeNumber,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      badgeVersion: p.badgeVersion ?? 1,
      displayName: p.displayName,
      rollOrRegNo: p.rollOrRegNo,
      branch: p.branch,
      year: p.year,
      joinCode: p.joinCode,
      qrToken: p.qrToken,
      backupCode: p.backupCode,
      claimQrPayload: buildClaimQrPayload(p.joinCode),
      tagQrPayload: buildTagQrPayload(p.qrToken),
      isDemo: p.isDemo,
    };
  });

  const checkpoints = chkSnap.docs.map((d) => {
    const c = d.data() as CheckpointDoc;
    return {
      ...c,
      qrPayload: buildCheckpointQrPayload(c.qrToken),
    };
  });

  return NextResponse.json({
    ok: true,
    badges,
    checkpoints,
  });
}
