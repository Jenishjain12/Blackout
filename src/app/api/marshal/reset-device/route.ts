import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { marshalResetDeviceSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = marshalResetDeviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid player ID.' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('players_admin').doc(parsed.data.playerId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  const player = snap.data() as PlayerAdminDoc;
  const oldUid = player.uid;
  const nowMs = Date.now();

  const batch = db.batch();
  batch.update(ref, {
    uid: null,
    updatedAtMs: nowMs,
  });
  if (oldUid) {
    batch.delete(db.collection('players_private').doc(oldUid));
  }
  await batch.commit();

  await writeAuditLog({
    action: 'DEVICE_BINDING_RESET',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: player.playerId,
    metadata: { playerName: player.displayName, previousUid: oldUid },
  });

  return NextResponse.json({
    ok: true,
    message: `${player.displayName} unlinked. They can re-claim badge code ${player.joinCode} on their new phone.`,
  });
}
