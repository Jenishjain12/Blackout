import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminRestorePlayerSchema } from '@/lib/validation';
import { restorePlayerIntoLoop } from '@/lib/safe-zone-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let note = '';
  let resolveDisputeId: string | undefined;
  const contentLength = Number(req.headers.get('content-length') || '0');
  if (contentLength > 0) {
    const bodyRes = await readBoundedJson(req);
    if (!bodyRes.ok) return bodyRes.response;
    const parsed = adminRestorePlayerSchema.safeParse(bodyRes.body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid restore payload.' }, { status: 400 });
    }
    note = parsed.data.note;
    resolveDisputeId = parsed.data.resolveDisputeId;
  }

  const { id } = await context.params;
  const res = await restorePlayerIntoLoop({
    playerId: id,
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    note,
    resolveDisputeId,
  });

  if (!res.ok) {
    return NextResponse.json(
      { error: res.error || 'Could not restore player.' },
      { status: res.httpStatus ?? 409 }
    );
  }

  return NextResponse.json({
    ok: true,
    message: `${res.displayName} restored cleanly into the active target loop (tags preserved).`,
  });
}
