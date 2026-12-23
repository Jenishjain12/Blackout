import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { computeMicroAwards } from '@/lib/awards';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';
import type { AwardId, AwardsSummaryDoc, PlayerAdminDoc } from '@/types/game';

export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const snap = await getAdminDb().collection('awards_summary').doc('current').get();
  return NextResponse.json({
    ok: true,
    summary: snap.exists ? (snap.data() as AwardsSummaryDoc) : null,
  });
}

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const [playersSnap, existingSnap] = await Promise.all([
    db.collection('players_admin').get(),
    db.collection('awards_summary').doc('current').get(),
  ]);

  const players = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const existing = existingSnap.exists ? (existingSnap.data() as AwardsSummaryDoc) : null;
  const allDemo = players.length > 0 && players.every((p) => p.isDemo);

  const summary = computeMicroAwards({
    players,
    minMarathonMeters: allDemo ? 1 : 200,
    existingOverrides: existing?.awards,
  });

  await db.collection('awards_summary').doc('current').set(summary);

  // Sync earned award IDs onto players_admin for fast lookup
  const earnedByPlayer = new Map<string, AwardId[]>();
  for (const id of Object.keys(summary.awards) as AwardId[]) {
    const wid = summary.awards[id].winnerPlayerId;
    if (!wid) continue;
    const arr = earnedByPlayer.get(wid) ?? [];
    arr.push(id);
    earnedByPlayer.set(wid, arr);
  }

  const batch = db.batch();
  for (const p of players) {
    batch.update(db.collection('players_admin').doc(p.playerId), {
      microAwards: earnedByPlayer.get(p.playerId) ?? [],
    });
  }
  batch.set(
    gameStateRef(),
    { awardsPubliclyVisible: true, updatedAtMs: Date.now() },
    { merge: true }
  );
  await batch.commit();

  await writeAuditLog({
    action: 'AWARDS_COMPUTED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { totalParticipants: players.length },
  });

  return NextResponse.json({
    ok: true,
    summary,
    message: 'All 6 ceremony awards computed and published!',
  });
}
