import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { buildCeremonySlides } from '@/lib/awards';
import { getOrInitGameState } from '@/lib/server-game';
import type { AwardsSummaryDoc } from '@/types/game';

/**
 * Serves sanitized Ceremony Carousel slides for `/display` strictly when
 * `awardsPubliclyVisible === true` (returns `403 AWARDS_NOT_PUBLISHED` otherwise).
 */
export async function GET() {
  const gs = await getOrInitGameState();
  if (!gs.awardsPubliclyVisible && gs.phase !== 'ENDED') {
    return NextResponse.json(
      { error: 'Awards have not been published yet.', code: 'AWARDS_NOT_PUBLISHED' },
      { status: 403 }
    );
  }

  const snap = await getAdminDb().collection('awards_summary').doc('current').get();
  if (!snap.exists) {
    return NextResponse.json(
      { error: 'Awards have not been computed yet.', code: 'AWARDS_NOT_COMPUTED' },
      { status: 404 }
    );
  }

  const summary = snap.data() as AwardsSummaryDoc;
  const slides = buildCeremonySlides(summary);

  return NextResponse.json(
    {
      ok: true,
      slides,
      totalParticipants: summary.totalParticipants,
      computedAtMs: summary.computedAtMs,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
