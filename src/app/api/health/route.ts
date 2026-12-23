import { NextResponse } from 'next/server';

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'BLACKOUT // PRAVAH 2027',
    serverTimeMs: Date.now(),
  });
}
