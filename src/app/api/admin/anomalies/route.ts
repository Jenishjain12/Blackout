import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import type { AnomalyAlertDoc, AnomalyAlertStatus } from '@/types/game';

export async function GET(req: NextRequest) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const statusParam = (req.nextUrl.searchParams.get('status') || 'ALL').toUpperCase();
  const snap = await getAdminDb()
    .collection('anomaly_alerts')
    .orderBy('createdAtMs', 'desc')
    .limit(150)
    .get();

  const all = snap.docs.map((d) => d.data() as AnomalyAlertDoc);
  const validStatuses = new Set<AnomalyAlertStatus>(['OPEN', 'REVIEWED_OK', 'ACTION_TAKEN']);
  const filtered = validStatuses.has(statusParam as AnomalyAlertStatus)
    ? all.filter((a) => a.status === statusParam)
    : all;

  return NextResponse.json({
    ok: true,
    alerts: filtered,
    counts: {
      all: all.length,
      open: all.filter((a) => a.status === 'OPEN').length,
      reviewedOk: all.filter((a) => a.status === 'REVIEWED_OK').length,
      actionTaken: all.filter((a) => a.status === 'ACTION_TAKEN').length,
    },
  });
}
