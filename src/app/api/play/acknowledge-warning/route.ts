import { NextResponse } from 'next/server';
import { verifyFirebaseUser } from '@/lib/auth';
import { acknowledgeWarningSchema } from '@/lib/validation';
import { acknowledgeComplianceWarning } from '@/lib/compliance-service';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = acknowledgeWarningSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Confirmation required.' },
      { status: 400 }
    );
  }

  try {
    const res = await acknowledgeComplianceWarning({
      uid: auth.user.uid,
      warningId: parsed.data.warningId,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    return NextResponse.json({ ok: true, badgeStrikes: res.badgeStrikes });
  } catch (err) {
    console.error('[api/play/acknowledge-warning]', err);
    return NextResponse.json(
      { error: 'Could not acknowledge warning. Please retry.' },
      { status: 500 }
    );
  }
}
