import { NextResponse, type NextRequest } from 'next/server';
import {
  REVIEWER_COOKIE_NAME,
  signReviewerSession,
  verifyReviewerActorAuth,
  verifyReviewerPin,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, hashClientIp, rateLimit429Response } from '@/lib/rate-limit';
import { reviewerAuthSchema } from '@/lib/validation';

export async function GET(req: NextRequest) {
  const auth = await verifyReviewerActorAuth(req);
  if (!auth.ok) return NextResponse.json({ authenticated: false });
  return NextResponse.json({
    authenticated: true,
    role: auth.role,
    actorLabel: auth.actorLabel,
  });
}

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = reviewerAuthSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Enter a valid Reviewer PIN.' },
      { status: 400 }
    );
  }

  const limit = await checkFirestoreRateLimit({
    routeKey: 'reviewer_auth',
    identity: hashClientIp(req),
    limit: 5,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.allowed) {
    return rateLimit429Response(
      `Too many wrong PIN attempts — locked for ${limit.retryAfterSeconds}s.`,
      limit.retryAfterSeconds
    );
  }

  const check = verifyReviewerPin(parsed.data.pin);
  if (!check.configured) {
    return NextResponse.json(
      {
        error: 'REVIEWER_PIN_HASH is not configured. Sign in via Marshal or Admin.',
        code: 'REVIEWER_PIN_NOT_CONFIGURED',
      },
      { status: 503 }
    );
  }
  if (!check.valid) {
    return NextResponse.json({ error: 'Invalid Reviewer PIN.' }, { status: 401 });
  }

  const res = NextResponse.json({
    ok: true,
    role: 'REVIEWER',
    actorLabel: 'Photo Reviewer',
  });
  res.cookies.set(REVIEWER_COOKIE_NAME, signReviewerSession(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 8 * 60 * 60,
  });
  return res;
}
