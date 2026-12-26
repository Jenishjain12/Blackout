import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { DEFAULT_PASS_CONFIG } from '@/lib/pass-engine';
import { formatPublicCode } from '@/lib/game-engine';
import { getCachedGameState } from '@/lib/server-game';
import type { PassConfig, PassRedemptionDoc, PlayerAdminDoc } from '@/types/game';

/**
 * Admin Passes & Rations dashboard payload.
 * Uses `.select(...)` projection (never loads tokens, GPS, or trails!).
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const [gs, playersSnap, recentSnap] = await Promise.all([
    getCachedGameState(),
    db
      .collection('players_admin')
      .select(
        'playerId',
        'badgeNumber',
        'publicCode',
        'displayName',
        'branch',
        'year',
        'status',
        'passTokenHash',
        'passVersion',
        'refreshmentRedemption',
        'jammingRedemption',
        'passDuplicateAttemptsCount',
        'isDemo'
      )
      .orderBy('badgeNumber', 'asc')
      .get(),
    db
      .collection('pass_redemptions')
      .orderBy('redeemedAtMs', 'desc')
      .limit(40)
      .get(),
  ]);

  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };
  let totalEligible = 0;
  let refreshmentClaimed = 0;
  let jammingEntered = 0;
  let duplicateAttempts = 0;
  let missingTokens = 0;

  const players = playersSnap.docs.map((d) => {
    const p = d.data() as Partial<PlayerAdminDoc>;
    const eligible =
      p.status === 'ALIVE' ||
      p.status === 'ELIMINATED' ||
      p.status === 'CHECKED_IN' ||
      (p.status === 'DISQUALIFIED' && passConfig.allowDisqualifiedPassAccess);
    if (eligible) totalEligible++;
    if (p.refreshmentRedemption?.redeemed) refreshmentClaimed++;
    if (p.jammingRedemption?.redeemed) jammingEntered++;
    duplicateAttempts += p.passDuplicateAttemptsCount ?? 0;
    if (!p.passTokenHash) missingTokens++;

    return {
      playerId: p.playerId!,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber ?? 0),
      displayName: p.displayName ?? '',
      branch: p.branch ?? '',
      year: p.year ?? '',
      status: p.status ?? 'REGISTERED',
      hasPassToken: Boolean(p.passTokenHash),
      passVersion: p.passVersion ?? 1,
      refreshmentRedemption: p.refreshmentRedemption ?? null,
      jammingRedemption: p.jammingRedemption ?? null,
      duplicateAttempts: p.passDuplicateAttemptsCount ?? 0,
      isDemo: Boolean(p.isDemo),
    };
  });

  const recentRedemptions = recentSnap.docs.map((d) => d.data() as PassRedemptionDoc);
  const revokedAttempts = recentRedemptions.filter((r) => r.result === 'REVOKED_BLOCKED').length;

  return NextResponse.json({
    ok: true,
    passConfig,
    kpis: {
      totalEligible,
      refreshmentClaimed,
      jammingEntered,
      duplicateAttempts,
      revokedAttempts,
      missingTokens,
    },
    players,
    recentRedemptions,
  });
}
