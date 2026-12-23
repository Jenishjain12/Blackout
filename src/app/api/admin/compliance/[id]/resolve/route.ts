import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminComplianceResolveSchema } from '@/lib/validation';
import {
  dismissComplianceReport,
  issueComplianceWarning,
  resolveComplianceDisqualification,
  resolveComplianceForfeitTag,
} from '@/lib/compliance-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id: reportId } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = adminComplianceResolveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid resolution payload.' },
      { status: 400 }
    );
  }

  const actorLabel = auth.user.email || 'Admin';

  try {
    if (parsed.data.action === 'WARN') {
      const res = await issueComplianceWarning({
        reportId,
        adminMessage: parsed.data.adminMessage,
        actionNote: parsed.data.actionNote,
        broadcastReminder: parsed.data.broadcastReminder,
        actorRole: 'ADMIN',
        actorId: auth.user.uid,
        actorLabel,
      });
      if (!res.ok) return NextResponse.json({ error: res.message }, { status: res.httpStatus });
      return NextResponse.json(res);
    }

    if (parsed.data.action === 'DISMISS') {
      const res = await dismissComplianceReport({
        reportId,
        actionNote: parsed.data.actionNote,
        flagFalseReport: parsed.data.flagFalseReport,
        actorId: auth.user.uid,
        actorLabel,
      });
      if (!res.ok) return NextResponse.json({ error: res.message }, { status: res.httpStatus });
      return NextResponse.json(res);
    }

    if (parsed.data.action === 'DQ') {
      const res = await resolveComplianceDisqualification({
        reportId,
        actionNote: parsed.data.actionNote,
        broadcastReminder: parsed.data.broadcastReminder,
        actorId: auth.user.uid,
        actorLabel,
      });
      if (!res.ok) return NextResponse.json({ error: res.message }, { status: res.httpStatus });
      return NextResponse.json(res);
    }

    // FORFEIT_TAG
    const res = await resolveComplianceForfeitTag({
      reportId,
      actionNote: parsed.data.actionNote,
      broadcastReminder: parsed.data.broadcastReminder,
      actorId: auth.user.uid,
      actorLabel,
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: res.message, code: res.code },
        { status: res.httpStatus }
      );
    }
    return NextResponse.json(res);
  } catch (err) {
    console.error('[api/admin/compliance/resolve]', err);
    return NextResponse.json(
      { error: 'Failed to resolve compliance report.' },
      { status: 500 }
    );
  }
}
