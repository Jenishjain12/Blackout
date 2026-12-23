import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminReissueBadgeSchema } from '@/lib/validation';
import { reissuePlayerBadge } from '@/lib/badge-service';
import { redactForLog } from '@/lib/env';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminReissueBadgeSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid reissue payload.' },
      { status: 400 }
    );
  }

  const { id: playerId } = await context.params;
  try {
    const res = await reissuePlayerBadge({
      playerId,
      reason: parsed.data.reason,
      note: parsed.data.note,
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    return NextResponse.json(res);
  } catch (err) {
    console.error('[api/admin/players/reissue-badge]', redactForLog(err));
    return NextResponse.json({ error: 'Failed to reissue badge.' }, { status: 500 });
  }
}
