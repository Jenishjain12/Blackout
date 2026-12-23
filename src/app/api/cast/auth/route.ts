import { NextResponse, type NextRequest } from 'next/server';
import {
  CASTER_COOKIE_NAME,
  extractBearerToken,
  signCasterSession,
  verifyAdminAuth,
  verifyCasterPin,
  verifyCasterToken,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import {
  checkFirestoreRateLimit,
  hashClientIp,
  rateLimit429Response,
} from '@/lib/rate-limit';
import { casterAuthSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';

export async function GET(req: NextRequest) {
  const token = req.cookies.get(CASTER_COOKIE_NAME)?.value;
  const caster = verifyCasterToken(token);
  if (caster) {
    return NextResponse.json(
      { authenticated: true, role: 'CASTER', expiresAtMs: caster.expiresAtMs },
      { headers: { 'Cache-Control': 'no-store, private' } }
    );
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const admin = await verifyAdminAuth(req);
    if (admin.ok) {
      return NextResponse.json(
        { authenticated: true, role: 'ADMIN', email: admin.user.email },
        { headers: { 'Cache-Control': 'no-store, private' } }
      );
    }
  }

  return NextResponse.json(
    { authenticated: false, role: null },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
}

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = casterAuthSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid Caster PIN.' }, { status: 400 });
  }

  const ipHash = hashClientIp(req);
  const rate = await checkFirestoreRateLimit({
    routeKey: 'caster_auth_ip',
    identity: ipHash,
    limit: 5,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return rateLimit429Response(
      `Too many Caster PIN attempts. Retry in ${rate.retryAfterSeconds}s.`,
      rate.retryAfterSeconds
    );
  }

  const check = verifyCasterPin(parsed.data.pin);
  if (!check.configured) {
    return NextResponse.json(
      {
        error:
          'Caster PIN is not configured on the server. Set CASTER_PIN_HASH (or CASTER_PIN) in environment variables.',
      },
      { status: 503 }
    );
  }
  if (!check.valid) {
    await writeAuditLog({
      action: 'CASTER_LOGIN_FAILED',
      actorRole: 'CASTER',
      actorId: 'caster',
      actorLabel: 'MC / Caster',
      metadata: { ipHash },
    }).catch(() => undefined);
    return NextResponse.json({ error: 'Invalid Caster PIN.' }, { status: 401 });
  }

  const sessionToken = signCasterSession();
  await writeAuditLog({
    action: 'CASTER_LOGIN',
    actorRole: 'CASTER',
    actorId: 'caster',
    actorLabel: 'MC / Caster',
    metadata: { ipHash },
  }).catch(() => undefined);

  const res = NextResponse.json(
    { ok: true, role: 'CASTER' },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
  res.cookies.set(CASTER_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 8 * 60 * 60, // 8h fest broadcast TTL
  });
  return res;
}
