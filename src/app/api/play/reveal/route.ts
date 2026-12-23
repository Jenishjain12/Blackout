import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { serializeRevealSnapshotForViewer } from '@/lib/gps-service';
import { getOrInitGameState } from '@/lib/server-game';
import type { RevealSnapshotDoc } from '@/types/game';

/**
 * Serves the active frozen Post-Wave Global Reveal snapshot to an authenticated player.
 * Strips all `playerId`s, NEVER labels `isHunter`, returns `410 GONE` once expired.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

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
    viewer: 'PLAYER',
    callerPlayerId: auth.player.playerId,
    callerTargetId: auth.player.targetId,
    callerRestricted: Boolean(auth.player.isRestricted),
  });

  if (!serialized.ok) {
    return NextResponse.json({ error: serialized.error }, { status: 410 });
  }

  return NextResponse.json(serialized, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
