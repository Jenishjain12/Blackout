import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { sectorCheckInSchema } from '@/lib/validation';
import { getSectorMap } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = sectorCheckInSchema.safeParse(body);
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
