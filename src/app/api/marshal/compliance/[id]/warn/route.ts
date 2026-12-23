import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { marshalComplianceWarnSchema } from '@/lib/validation';
import { issueComplianceWarning } from '@/lib/compliance-service';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id: reportId } = await context.params;
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const parsed = marshalComplianceWarnSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid warning payload.' },
      { status: 400 }
    );
  }

  try {
    const res = await issueComplianceWarning({
      reportId,
      adminMessage: parsed.data.adminMessage,
      actionNote: parsed.data.actionNote,
      broadcastReminder: false,
      actorRole: auth.role,
      actorId: auth.actorId,
      actorLabel: auth.actorLabel,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    return NextResponse.json(res);
  } catch (err) {
    console.error('[api/marshal/compliance/warn]', err);
    return NextResponse.json({ error: 'Failed to issue Strike 1 warning.' }, { status: 500 });
  }
}
