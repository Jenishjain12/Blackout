import { NextResponse, type NextRequest } from 'next/server';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { acknowledgeWarningSchema } from '@/lib/validation';
import { acknowledgeComplianceWarning } from '@/lib/compliance-service';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = acknowledgeWarningSchema.safeParse(bodyRes.body);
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
