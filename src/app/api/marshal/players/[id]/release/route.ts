import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { marshalReleasePlayerSchema } from '@/lib/validation';
import { releaseRedZoneLock } from '@/lib/gps-service';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalReleasePlayerSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid release request.' }, { status: 400 });
  }

  const { id } = await context.params;
  const res = await releaseRedZoneLock({
    playerId: id,
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    note: parsed.data.note || 'Verified outside Red Zone by Marshal.',
  });

  if (!res.ok) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    message: `${res.displayName} released back into active play.`,
  });
}
