import { NextResponse } from 'next/server';
import { CASTER_COOKIE_NAME } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const res = NextResponse.json(
    { ok: true },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
  res.cookies.delete(CASTER_COOKIE_NAME);
  return res;
}
