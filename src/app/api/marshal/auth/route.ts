import { NextResponse } from 'next/server';
import { MARSHAL_COOKIE_NAME } from '@/lib/constants';
import { parseMarshalPins, signMarshalSession, verifyMarshalToken } from '@/lib/auth';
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

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(MARSHAL_COOKIE_NAME);
  return res;
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = marshalAuthSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid Marshal PIN.' }, { status: 400 });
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
    metadata: {},
  }).catch(() => undefined);

  const res = NextResponse.json({ ok: true, marshalId: matchedId });
  res.cookies.set(MARSHAL_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 12 * 60 * 60,
  });
  return res;
}
