import { NextResponse } from 'next/server';
import { MARSHAL_COOKIE_NAME } from '@/lib/constants';
import { parseMarshalPins, signMarshalSession, verifyMarshalToken } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import {
  checkFirestoreRateLimit,
  hashClientIp,
  rateLimit429Response,
} from '@/lib/rate-limit';
import { timingSafeEqualStr } from '@/lib/game-engine';
import { marshalAuthSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import { cookies } from 'next/headers';

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(MARSHAL_COOKIE_NAME)?.value;
  const session = verifyMarshalToken(token);
  if (!session) {
    return NextResponse.json({ authenticated: false });
  }
  return NextResponse.json({
    authenticated: true,
    marshalId: session.marshalId,
  });
}

export async function DELETE(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const res = NextResponse.json({ ok: true });
  res.cookies.delete(MARSHAL_COOKIE_NAME);
  return res;
}

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalAuthSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid Marshal PIN.' }, { status: 400 });
  }

  const ipHash = hashClientIp(req);
  const rate = await checkFirestoreRateLimit({
    routeKey: 'marshal_auth_ip',
    identity: ipHash,
    limit: 5,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return rateLimit429Response(
      `Too many Marshal PIN attempts. Retry in ${rate.retryAfterSeconds}s.`,
      rate.retryAfterSeconds
    );
  }

  const pinMap = parseMarshalPins();
  if (pinMap.size === 0) {
    return NextResponse.json(
      { error: 'No Marshal PINs configured on server. Set MARSHAL_PINS in environment.' },
      { status: 503 }
    );
  }

  const candidatePin = parsed.data.pin.trim();
  const requestedId = parsed.data.marshalId?.trim().toUpperCase();

  let matchedId: string | null = null;
  if (requestedId && pinMap.has(requestedId)) {
    const expected = pinMap.get(requestedId)!;
    if (timingSafeEqualStr(candidatePin, expected)) {
      matchedId = requestedId;
    }
  } else {
    for (const [id, pin] of pinMap.entries()) {
      if (timingSafeEqualStr(candidatePin, pin)) {
        matchedId = id;
        break;
      }
    }
  }

  if (!matchedId) {
    return NextResponse.json({ error: 'Invalid Marshal PIN.' }, { status: 401 });
  }

  const sessionToken = signMarshalSession(matchedId);
  await writeAuditLog({
    action: 'MARSHAL_LOGIN',
    actorRole: 'MARSHAL',
    actorId: matchedId,
    actorLabel: `Marshal ${matchedId}`,
    metadata: { ipHash },
  }).catch(() => undefined);

  const res = NextResponse.json({ ok: true, marshalId: matchedId });
  res.cookies.set(MARSHAL_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 6 * 60 * 60, // 6h shift TTL
  });
  return res;
}
