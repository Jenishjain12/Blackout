import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import type { DisputeDoc } from '@/types/game';

export async function GET(req: NextRequest) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const snap = await getAdminDb()
    .collection('disputes')
    .orderBy('createdAtMs', 'desc')
    .limit(50)
    .get();

  const disputes = snap.docs.map((d) => d.data() as DisputeDoc);
  return NextResponse.json({ ok: true, disputes });
}
