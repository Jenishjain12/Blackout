import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { marshalCheckInSchema } from '@/lib/validation';
import {
  recomputeAndUpdatePublicState,
  syncSinglePlayerPrivate,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = marshalCheckInSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid check-in request.' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('players_admin').doc(parsed.data.playerId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  const player = snap.data() as PlayerAdminDoc;
  if (player.status === 'ALIVE' || player.status === 'ELIMINATED' || player.status === 'DISQUALIFIED') {
    return NextResponse.json(
      { error: 'Player is already in an active or concluded round.' },
      { status: 409 }
    );
  }

  const nowMs = Date.now();
  const nextStatus = parsed.data.checkedIn ? 'CHECKED_IN' : 'REGISTERED';
  const updated: PlayerAdminDoc = {
    ...player,
    status: nextStatus,
    checkedInAtMs: parsed.data.checkedIn ? player.checkedInAtMs ?? nowMs : null,
    updatedAtMs: nowMs,
  };

  await ref.set(updated);
  await syncSinglePlayerPrivate(updated);
  await recomputeAndUpdatePublicState();
  await writeAuditLog({
    action: parsed.data.checkedIn ? 'MARSHAL_CHECKIN' : 'MARSHAL_UNCHECKIN',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: player.playerId,
    metadata: { playerName: player.displayName },
  });

  return NextResponse.json({ ok: true, status: nextStatus });
}
