import { NextResponse, type NextRequest } from 'next/server';
import { verifyReviewerActorAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { photoTagDecisionSchema } from '@/lib/validation';
import { decidePhotoTag } from '@/lib/photo-tag-service';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyReviewerActorAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = photoTagDecisionSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid decision payload.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const res = await decidePhotoTag({
    tagId: id,
    decision: parsed.data.decision,
    resolvedTargetPublicCode: parsed.data.resolvedTargetPublicCode,
    rejectReason: parsed.data.rejectReason,
    dqTargetRole: parsed.data.dqTargetRole,
    dqReason: parsed.data.dqReason,
    reviewNote: parsed.data.reviewNote,
    overrideEarlierConflict: parsed.data.overrideEarlierConflict,
    actorId: auth.actorId,
    actorRole: auth.role,
    actorLabel: auth.actorLabel,
  });

  if (!res.ok) {
    return NextResponse.json(
      {
        error: res.message,
        code: res.code,
        earlierConflict: res.earlierConflict,
      },
      { status: res.httpStatus }
    );
  }

  return NextResponse.json(res);
}
