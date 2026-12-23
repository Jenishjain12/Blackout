import { NextResponse } from 'next/server';
import { verifyFirebaseUser } from '@/lib/auth';
import { reportBadgeSchema } from '@/lib/validation';
import { createHunterComplianceReport } from '@/lib/compliance-service';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  // NOTE: Zod strips any spoofed `targetId` — server resolves `hunter.targetId` exclusively.
  const parsed = reportBadgeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid report details.' },
      { status: 400 }
    );
  }

  try {
    const res = await createHunterComplianceReport({
      hunterUid: auth.user.uid,
      reason: parsed.data.reason,
      sectorId: parsed.data.sectorId ?? null,
      note: parsed.data.note,
      hasOfflineProof: parsed.data.hasOfflineProof,
    });
    if (!res.ok) {
      return NextResponse.json(
        {
          error: res.message,
          code: res.code,
          retryAfterSeconds: res.retryAfterSeconds,
        },
        { status: res.httpStatus }
      );
    }
    return NextResponse.json({ ok: true, reportId: res.reportId, message: res.message });
  } catch (err) {
    console.error('[api/play/report-badge]', err);
    return NextResponse.json(
      { error: 'Unable to submit report right now. Please notify a Marshal.' },
      { status: 500 }
    );
  }
}
