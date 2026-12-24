import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { MAX_BODY_BYTES_EVIDENCE, readBoundedJson } from '@/lib/http-security';
import { marshalComplianceFlagSchema } from '@/lib/validation';
import { createMarshalSpotFlag } from '@/lib/compliance-service';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, MAX_BODY_BYTES_EVIDENCE);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalComplianceFlagSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid spot-flag payload.' },
      { status: 400 }
    );
  }

  try {
    const res = await createMarshalSpotFlag({
      playerId: parsed.data.playerId,
      reason: parsed.data.reason,
      sectorId: parsed.data.sectorId ?? null,
      note: parsed.data.note,
      issueImmediateWarning: parsed.data.issueImmediateWarning,
      adminMessage: parsed.data.adminMessage,
      evidence: parsed.data.evidence,
      actorRole: auth.role,
      actorId: auth.actorId,
      actorLabel: auth.actorLabel,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    return NextResponse.json(res);
  } catch (err) {
    console.error('[api/marshal/compliance/flag]', err);
    return NextResponse.json({ error: 'Failed to submit spot flag.' }, { status: 500 });
  }
}
