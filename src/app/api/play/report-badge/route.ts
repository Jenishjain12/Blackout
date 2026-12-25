import { NextRequest, NextResponse } from 'next/server';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { MAX_BODY_BYTES_EVIDENCE, readBoundedJson } from '@/lib/http-security';
import { reportBadgeSchema } from '@/lib/validation';
import { createHunterComplianceReport } from '@/lib/compliance-service';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, MAX_BODY_BYTES_EVIDENCE);
  if (!bodyRes.ok) return bodyRes.response;

  // `.strict()` rejects spoofed `targetId` — server resolves `hunter.targetId` exclusively.
  const parsed = reportBadgeSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid report details.' },
      { status: 400 }
    );
  }

  try {
    const res = await createHunterComplianceReport({
      hunterUid: auth.user.uid,
      hunterPlayerId: auth.player.playerId,
      reason: parsed.data.reason,
      sectorId: parsed.data.sectorId ?? null,
      note: parsed.data.note,
      hasOfflineProof: parsed.data.hasOfflineProof,
      evidence: parsed.data.evidence,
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
