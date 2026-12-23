import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Zero-Firestore-read clock-sync endpoint used by `/play`, `/display`, and
 * `/admin/cast` to estimate server clock offset via RTT midpoint sampling.
 */
export async function GET() {
  const serverNow = Date.now();
  return NextResponse.json(
    { serverNow, serverTimeMs: serverNow },
    { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
}
