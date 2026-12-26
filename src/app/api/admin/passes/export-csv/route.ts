import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { buildPassesCsv } from '@/lib/pass-engine';
import { formatPublicCode } from '@/lib/game-engine';
import { formatTimeIST } from '@/lib/cn';
import type { PlayerAdminDoc } from '@/types/game';

export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const snap = await getAdminDb()
    .collection('players_admin')
    .select(
      'badgeNumber',
      'publicCode',
      'displayName',
      'branch',
      'year',
      'status',
      'refreshmentRedemption',
      'jammingRedemption',
      'passDuplicateAttemptsCount'
    )
    .orderBy('badgeNumber', 'asc')
    .get();

  const rows = snap.docs.map((d) => {
    const p = d.data() as Partial<PlayerAdminDoc>;
    return {
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber ?? 0),
      displayName: p.displayName ?? '',
      branch: p.branch ?? '',
      year: p.year ?? '',
      status: p.status ?? '',
      refreshmentClaimed: p.refreshmentRedemption?.redeemed ? 'YES' : 'NO',
      refreshmentAt: p.refreshmentRedemption?.redeemedAt
        ? formatTimeIST(p.refreshmentRedemption.redeemedAt)
        : '',
      refreshmentDesk: p.refreshmentRedemption?.deskLabel ?? '',
      jammingEntered: p.jammingRedemption?.redeemed ? 'YES' : 'NO',
      jammingAt: p.jammingRedemption?.redeemedAt
        ? formatTimeIST(p.jammingRedemption.redeemedAt)
        : '',
      jammingDesk: p.jammingRedemption?.deskLabel ?? '',
      duplicateAttempts: p.passDuplicateAttemptsCount ?? 0,
    };
  });

  const csv = buildPassesCsv(rows);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="blackout-passes-ledger.csv"',
      'Cache-Control': 'no-store',
    },
  });
}
