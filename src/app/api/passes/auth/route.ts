import { NextResponse, type NextRequest } from 'next/server';
import {
  DESK_COOKIE_NAME,
  signDeskSession,
  verifyPassActorAuth,
  verifyPassDeskPin,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, hashClientIp, rateLimit429Response } from '@/lib/rate-limit';
import { passDeskAuthSchema } from '@/lib/validation';

export async function GET(req: NextRequest) {
  const auth = await verifyPassActorAuth(req);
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

  const parsed = passDeskAuthSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Enter a valid Pass Desk PIN.' },
      { status: 400 }
    );
  }

  const ipHash = hashClientIp(req);
  const limit = await checkFirestoreRateLimit({
    routeKey: 'pass_desk_auth',
    identity: ipHash,
    limit: 5,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.allowed) {
    return rateLimit429Response(
      `Too many wrong PIN attempts — locked for ${limit.retryAfterSeconds}s.`,
      limit.retryAfterSeconds
    );
  }

  const check = verifyPassDeskPin(parsed.data.pin);
  if (!check.configured) {
    return NextResponse.json(
      {
        error: 'PASS_DESK_PIN_HASH is not configured on this server. Sign in via Marshal or Admin.',
        code: 'DESK_PIN_NOT_CONFIGURED',
      },
      { status: 503 }
    );
  }
  if (!check.valid) {
    return NextResponse.json({ error: 'Invalid Pass Desk PIN.' }, { status: 401 });
  }

  const res = NextResponse.json({
    ok: true,
    role: 'DESK',
    actorLabel: 'Pass Desk',
  });
  res.cookies.set(DESK_COOKIE_NAME, signDeskSession(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 8 * 60 * 60,
  });
  return res;
}
