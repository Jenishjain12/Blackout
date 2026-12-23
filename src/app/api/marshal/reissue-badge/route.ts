import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { marshalReissueBadgeSchema } from '@/lib/validation';
import { reissuePlayerBadge } from '@/lib/badge-service';
import { redactForLog } from '@/lib/env';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalReissueBadgeSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid reissue payload.' },
      { status: 400 }
    );
  }

  try {
    const res = await reissuePlayerBadge({
      playerId: parsed.data.playerId,
      reason: parsed.data.reason,
      note: parsed.data.note,
      actorRole: auth.role,
      actorId: auth.actorId,
      actorLabel: auth.actorLabel,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }
    // Marshal gets confirmation + public metadata (never expose secrets back if not needed for slip)
    return NextResponse.json({
      ok: true,
      message: res.message,
      publicCode: res.badge.publicCode,
      badgeVersion: res.badge.badgeVersion,
    });
  } catch (err) {
    console.error('[api/marshal/reissue-badge]', redactForLog(err));
    return NextResponse.json({ error: 'Failed to reissue badge.' }, { status: 500 });
  }
}
