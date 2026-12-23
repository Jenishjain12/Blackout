import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { restrictionAppealSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import type { PlayerRestrictionInfo } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = restrictionAppealSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Add a brief note for the Marshal.' },
      { status: 400 }
    );
  }

  const player = auth.player;
  if (!player.isRestricted || !player.restriction) {
    return NextResponse.json(
      { error: 'You are not currently restricted.' },
      { status: 409 }
    );
  }

  const nowMs = Date.now();
  const nextRestriction: PlayerRestrictionInfo = {
    ...player.restriction,
    appealNote: parsed.data.note,
    appealStatus: 'PENDING',
  };

  const db = getAdminDb();
  await Promise.all([
    db.collection('players_admin').doc(player.playerId).set(
      { restriction: nextRestriction, updatedAtMs: nowMs },
      { merge: true }
    ),
    db.collection('players_private').doc(auth.user.uid).set(
      { restriction: nextRestriction, updatedAtMs: nowMs },
      { merge: true }
    ),
  ]);

  await writeAuditLog({
    action: 'RED_ZONE_APPEAL_SUBMITTED',
    actorRole: 'PLAYER',
    actorId: auth.user.uid,
    actorLabel: player.displayName,
    subjectPlayerId: player.playerId,
    metadata: { note: parsed.data.note, zoneName: nextRestriction.zoneName },
  });

  return NextResponse.json({
    ok: true,
    restriction: nextRestriction,
    message: 'Release request sent to Marshals. Step back outside the Red Zone.',
  });
}
