import { NextResponse, type NextRequest } from 'next/server';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { MAX_BODY_BYTES_EVIDENCE, readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { photoTagSubmitSchema } from '@/lib/validation';
import { submitPhotoTag } from '@/lib/photo-tag-service';
import { redactForLog } from '@/lib/env';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, MAX_BODY_BYTES_EVIDENCE);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = photoTagSubmitSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid photo-tag submission.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const [cooldown, perMin] = await Promise.all([
    checkFirestoreRateLimit({
      routeKey: 'photo_tag_cd',
      identity: auth.user.uid,
      limit: 1,
      windowMs: 8_000,
      nowMs,
    }),
    checkFirestoreRateLimit({
      routeKey: 'photo_tag_min',
      identity: auth.user.uid,
      limit: 10,
      windowMs: 60_000,
      nowMs,
    }),
  ]);
  if (!cooldown.allowed) {
    return rateLimit429Response(
      `Wait ${cooldown.retryAfterSeconds}s before submitting another photo-tag.`,
      cooldown.retryAfterSeconds
    );
  }
  if (!perMin.allowed) {
    return rateLimit429Response(
      `Capture rate limit reached — retry in ${perMin.retryAfterSeconds}s.`,
      perMin.retryAfterSeconds
    );
  }

  try {
    const res = await submitPhotoTag({
      hunter: auth.player,
      claimedTargetPublicCode: parsed.data.claimedTargetPublicCode ?? null,
      note: parsed.data.note,
      clientCapturedAtMs: parsed.data.clientCapturedAtMs,
      clientGps: parsed.data.clientGps ?? null,
      evidence: parsed.data.evidence,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message, code: res.code }, { status: res.httpStatus });
    }
    return NextResponse.json({
      ok: true,
      tagId: res.tag.id,
      serverReceivedAtMs: res.tag.serverReceivedAtMs,
      cooldownSeconds: res.cooldownSeconds,
      conflictFlags: res.tag.conflictFlags,
    });
  } catch (err) {
    console.error('[api/play/photo-tag]', redactForLog(err));
    return NextResponse.json({ error: 'Unable to submit photo-tag right now.' }, { status: 500 });
  }
}
