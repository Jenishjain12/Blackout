import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { serializeRevealSnapshotForViewer } from '@/lib/gps-service';
import { getOrInitGameState } from '@/lib/server-game';
import type { RevealSnapshotDoc } from '@/types/game';

/**
 * Public LED display reveal snapshot (`/api/display/reveal`).
 * Returns anonymous blips (unless Admin overrides `NAMED_BLIPS`), zero `playerId`s,
 * and returns `410 GONE` once expired.
 */
export async function GET() {
  const gs = await getOrInitGameState();
  const active = gs.activeReveal;
  if (!active) {
    return NextResponse.json(
      { error: 'No active Global Reveal right now.' },
      { status: 410 }
    );
  }

  const snap = await getAdminDb()
    .collection('reveal_snapshots')
    .doc(active.revealId)
    .get();
  if (!snap.exists) {
    return NextResponse.json(
      { error: 'Reveal snapshot expired or purged.' },
      { status: 410 }
    );
  }

  const serialized = serializeRevealSnapshotForViewer({
    snapshot: snap.data() as RevealSnapshotDoc,
    viewer: 'DISPLAY',
  });

  if (!serialized.ok) {
    return NextResponse.json({ error: serialized.error }, { status: 410 });
  }

  return NextResponse.json(serialized, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
