import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { sectorCheckInSchema } from '@/lib/validation';
import { getSectorMap } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = sectorCheckInSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Select a valid campus sector.' }, { status: 400 });
  }

  const db = getAdminDb();
  const sectorMap = await getSectorMap();
  const sector = sectorMap.get(parsed.data.sectorId);
  if (!sector) {
    return NextResponse.json({ error: 'Sector not found.' }, { status: 404 });
  }

  const snap = await db
    .collection('players_admin')
    .where('uid', '==', auth.user.uid)
    .limit(1)
    .get();
  if (snap.empty) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  const player = snap.docs[0].data() as PlayerAdminDoc;
  const nowMs = Date.now();

  const batch = db.batch();
  batch.update(snap.docs[0].ref, {
    lastSectorId: sector.id,
    updatedAtMs: nowMs,
  });
  batch.set(
    db.collection('players_private').doc(auth.user.uid),
    {
      currentSectorId: sector.id,
      currentSectorName: sector.name,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  await batch.commit();

  return NextResponse.json({
    ok: true,
    sectorId: sector.id,
    sectorName: sector.name,
  });
}
