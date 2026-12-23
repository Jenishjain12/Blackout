import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { buildSanitizedDossier } from '@/lib/awards';
import { getOrInitGameState } from '@/lib/server-game';
import type { AwardsSummaryDoc, PlayerAdminDoc } from '@/types/game';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const db = getAdminDb();
  const [gs, allSnap, awardsSnap] = await Promise.all([
    getOrInitGameState(),
    db.collection('players_admin').get(),
    db.collection('awards_summary').doc('current').get(),
  ]);

  const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const player = allPlayers.find((p) => p.playerId === id);
  if (!player) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  const awardsSummary = awardsSnap.exists ? (awardsSnap.data() as AwardsSummaryDoc) : null;
  const dossier = buildSanitizedDossier({
    player,
    allPlayers,
    gameState: gs,
    awardsSummary,
  });

  return NextResponse.json({ ok: true, dossier });
}
