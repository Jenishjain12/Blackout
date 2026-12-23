import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminDirectWarnSchema } from '@/lib/validation';
import { issueComplianceWarning } from '@/lib/compliance-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id: playerId } = await context.params;
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const parsed = adminDirectWarnSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid warning payload.' },
      { status: 400 }
    );
  }

  try {
    const res = await issueComplianceWarning({
      directPlayerId: playerId,
      directReason: parsed.data.reason,
      adminMessage: parsed.data.adminMessage,
      actionNote: parsed.data.actionNote,
      broadcastReminder: parsed.data.broadcastReminder,
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    return NextResponse.json(res);
  } catch (err) {
    console.error('[api/admin/players/warn]', err);
    return NextResponse.json(
      { error: 'Failed to send compliance warning.' },
      { status: 500 }
    );
  }
}
