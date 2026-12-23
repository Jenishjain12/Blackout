import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { buildSanitizedDossier } from '@/lib/awards';
import { getOrInitGameState } from '@/lib/server-game';
import type { AwardsSummaryDoc, PlayerAdminDoc } from '@/types/game';

/**
 * Returns caller's strictly sanitized 9:16 Story Dossier payload.
 * Blocked while caller is ALIVE during open play so nobody probes mid-game hunter proximity!
 */
export async function GET(req: NextRequest) {
  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const gs = await getOrInitGameState();
  const player = auth.player;

  if (player.status === 'ALIVE' && gs.phase !== 'ENDED') {
    return NextResponse.json(
      {
        error: 'Your classified dossier unlocks after elimination or when the round concludes.',
        code: 'DOSSIER_LOCKED_WHILE_ALIVE',
      },
      { status: 403 }
    );
  }

  const [allSnap, awardsSnap] = await Promise.all([
    db.collection('players_admin').get(),
    db.collection('awards_summary').doc('current').get(),
  ]);

  const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const awardsSummary = awardsSnap.exists ? (awardsSnap.data() as AwardsSummaryDoc) : null;

  const dossier = buildSanitizedDossier({
    player,
    allPlayers,
    gameState: gs,
    awardsSummary,
  });

  return NextResponse.json(
    { ok: true, dossier },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
}
