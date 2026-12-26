import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPassActorAuth } from '@/lib/auth';
import { formatPublicCode } from '@/lib/game-engine';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Pass-safe player lookup for `/marshal/passes` — zero targetId, hunterId, or GPS coords.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyPassActorAuth(req);
  if (!auth.ok) return auth.response;

  const query = (req.nextUrl.searchParams.get('query') || '').trim().toUpperCase();
  if (!query) {
    return NextResponse.json({ ok: true, players: [] });
  }

  const snap = await getAdminDb()
    .collection('players_admin')
    .select(
      'playerId',
      'badgeNumber',
      'publicCode',
      'displayName',
      'branch',
      'year',
      'status',
      'refreshmentRedemption',
      'jammingRedemption'
    )
    .get();

  const matches = snap.docs
    .map((d) => d.data() as Partial<PlayerAdminDoc>)
    .filter((p) => {
      const code = (p.publicCode || formatPublicCode(p.badgeNumber ?? 0)).toUpperCase();
      return (
        code === query ||
        code.includes(query) ||
        (p.displayName || '').toUpperCase().includes(query)
      );
    })
    .slice(0, 12)
    .map((p) => ({
      playerId: p.playerId,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber ?? 0),
      displayName: p.displayName,
      branch: p.branch,
      year: p.year,
      status: p.status,
      refreshmentRedeemedAt: p.refreshmentRedemption?.redeemed
        ? p.refreshmentRedemption.redeemedAt ?? null
        : null,
      jammingRedeemedAt: p.jammingRedemption?.redeemed
        ? p.jammingRedemption.redeemedAt ?? null
        : null,
    }));

  return NextResponse.json({ ok: true, players: matches });
}
