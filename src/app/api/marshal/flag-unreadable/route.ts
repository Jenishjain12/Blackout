import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { marshalFlagUnreadableSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalFlagUnreadableSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid player ID.' }, { status: 400 });
  }

  const ref = getAdminDb().collection('players_admin').doc(parsed.data.playerId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  await ref.update({
    badgeUnreadableNeedsReprint: true,
    updatedAtMs: Date.now(),
  });
  await writeAuditLog({
    action: 'BADGE_UNREADABLE_NEEDS_REPRINT',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: parsed.data.playerId,
    metadata: { note: parsed.data.note || null },
  });

  return NextResponse.json({
    ok: true,
    message: 'Flagged as BADGE_UNREADABLE_NEEDS_REPRINT. Use Reissue Badge to print a fresh slip.',
  });
}
