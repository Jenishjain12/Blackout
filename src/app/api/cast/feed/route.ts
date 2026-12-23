import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyCasterOrAdminAuth } from '@/lib/auth';
import { buildCastFeedPayload, DEFAULT_CASTER_CONFIG } from '@/lib/caster-engine';
import { getLocationStore } from '@/lib/location-store';
import { getOrInitGameState } from '@/lib/server-game';
import type {
  AwardsSummaryDoc,
  CastStateDoc,
  PlayerAdminDoc,
  PublicEventDoc,
  SectorDoc,
} from '@/types/game';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await verifyCasterOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const isAdmin = auth.role === 'ADMIN';
  const castRef = db.collection('cast_state').doc('current');

  try {
    const [gameState, castSnap] = await Promise.all([
      getOrInitGameState(),
      castRef.get(),
    ]);

    const cfg = {
      ...DEFAULT_CASTER_CONFIG,
      ...(gameState.casterConfig ?? {}),
    };
    const refreshIntervalMs = Math.max(8, Math.min(30, cfg.castRefreshIntervalSec)) * 1000;
    const existing = castSnap.exists ? (castSnap.data() as CastStateDoc) : null;
    const demoBurstActive = Boolean(existing?.demoBurstUntilMs && existing.demoBurstUntilMs > nowMs);
    const forceRefresh = req.nextUrl.searchParams.get('refresh') === '1' && isAdmin;

    // Serve cached sanitized payload when fresh (1-2 reads total — quota-safe for multiple MC tablets!)
    if (
      !forceRefresh &&
      existing?.cachedFeed &&
      existing.lastComputedAtMs > 0 &&
      nowMs - existing.lastComputedAtMs < refreshIntervalMs &&
      existing.cachedFeed.phase === gameState.phase
    ) {
      return NextResponse.json(
        {
          ...existing.cachedFeed,
          serverNowMs: nowMs,
          permissions: {
            canTriggerDisplayBanners: cfg.casterCanTriggerDisplayBanners || isAdmin,
            canTriggerWaves: cfg.casterCanTriggerWaves || isAdmin,
            isAdmin,
          },
        },
        { headers: { 'Cache-Control': 'no-store, private' } }
      );
    }

    // Recompute sanitized aggregate payload server-side
    const [playersSnap, sectorsSnap, eventsSnap, liveLocations, awardsSnap] = await Promise.all([
      db.collection('players_admin').get(),
      db.collection('sectors').get(),
      db.collection('public_events').orderBy('timestampMs', 'desc').limit(20).get(),
      getLocationStore().getAllLiveLocations(),
      gameState.phase === 'ENDED'
        ? db.collection('awards_summary').doc('current').get()
        : Promise.resolve(null),
    ]);

    const players = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const sectors = sectorsSnap.docs.map((d) => d.data() as SectorDoc);
    const recentEvents = eventsSnap.docs.map((d) => d.data() as PublicEventDoc);
    const awardsSummary =
      awardsSnap && awardsSnap.exists ? (awardsSnap.data() as AwardsSummaryDoc) : null;

    // Prune expired cooldowns to keep cast_state/current compact
    const prunedCooldowns: Record<string, number> = {};
    for (const [k, exp] of Object.entries(existing?.cooldowns ?? {})) {
      if (exp > nowMs) prunedCooldowns[k] = exp;
    }

    const payload = buildCastFeedPayload({
      gameState,
      players,
      locations: liveLocations,
      sectors,
      recentEvents,
      awardsSummary,
      casterConfig: cfg,
      cooldowns: prunedCooldowns,
      dismissedIds: (existing?.dismissedIds ?? []).slice(-100),
      spokenHistory: (existing?.spokenHistory ?? []).slice(0, 5),
      isAdmin,
      demoBurstActive,
      nowMs,
    });

    const nextState: CastStateDoc = {
      lastComputedAtMs: nowMs,
      cachedFeed: payload,
      cooldowns: prunedCooldowns,
      dismissedIds: (existing?.dismissedIds ?? []).slice(-100),
      spokenHistory: (existing?.spokenHistory ?? []).slice(0, 5),
      demoBurstUntilMs: demoBurstActive ? existing?.demoBurstUntilMs ?? null : null,
    };

    await castRef.set(nextState);

    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'no-store, private' },
    });
  } catch (err) {
    console.error('[api/cast/feed]', err);
    return NextResponse.json(
      { error: 'Unable to load Caster feed.' },
      { status: 500, headers: { 'Cache-Control': 'no-store, private' } }
    );
  }
}
