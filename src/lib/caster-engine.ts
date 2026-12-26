import { haversineMeters } from '@/lib/geo-math';
import { buildCeremonySlides } from '@/lib/awards';
import type {
  AwardsSummaryDoc,
  CastFeedPayload,
  CastProximitySummary,
  CastSectorHeatRow,
  CasterConfig,
  CasterCueCard,
  CasterCueUrgency,
  GameStatePublic,
  PlayerAdminDoc,
  PlayerLocationDoc,
  PublicEventDoc,
  SectorDoc,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // SPOILER-SAFE MC / CASTER DRAMA CUE ENGINE (PURE, UNIT-TESTABLE)
// Zero exact coordinates, zero playerIds, zero hunterIds, zero callsigns over
// the wire unless Admin explicitly unlocks post-game / named streaks!
// ==============================================================================

export const DEFAULT_CASTER_CONFIG: CasterConfig = {
  allowDarkPhaseProximityCues: false,
  minPlayersInSectorForCallout: 3,
  castAllowNamedStreaks: false,
  castCueCooldownSeconds: 60,
  castRefreshIntervalSec: 10,
  casterCanTriggerDisplayBanners: true,
  casterCanTriggerWaves: false,
  casterHinglishFlavor: false,
};

const URGENCY_RANK: Record<CasterCueUrgency, number> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

function coarseBand(meters: number): '<15m' | '15-30m' | '30-60m' | null {
  if (meters < 15) return '<15m';
  if (meters <= 30) return '15-30m';
  if (meters <= 60) return '30-60m';
  return null;
}

export function buildCastFeedPayload(input: {
  gameState: GameStatePublic;
  players: PlayerAdminDoc[];
  locations: PlayerLocationDoc[];
  sectors: SectorDoc[];
  recentEvents: PublicEventDoc[];
  awardsSummary: AwardsSummaryDoc | null;
  casterConfig?: Partial<CasterConfig>;
  cooldowns?: Record<string, number>;
  dismissedIds?: string[];
  spokenHistory?: CasterCueCard[];
  isAdmin: boolean;
  demoBurstActive?: boolean;
  nowMs?: number;
}): CastFeedPayload {
  const {
    gameState,
    players,
    locations,
    sectors,
    recentEvents,
    awardsSummary,
    cooldowns = {},
    dismissedIds = [],
    spokenHistory = [],
    isAdmin,
    demoBurstActive = false,
    nowMs = Date.now(),
  } = input;

  const cfg: CasterConfig = {
    ...DEFAULT_CASTER_CONFIG,
    ...(gameState.casterConfig ?? {}),
    ...(input.casterConfig ?? {}),
  };
  const hi = cfg.casterHinglishFlavor;
  const dismissedSet = new Set(dismissedIds);

  const byId = new Map(players.map((p) => [p.playerId, p]));
  const locById = new Map(locations.map((l) => [l.playerId, l]));
  const alivePlayers = players.filter((p) => p.status === 'ALIVE');
  const activeRestrictedCount = alivePlayers.filter((p) => Boolean(p.isRestricted)).length;
  const offlineCount = alivePlayers.filter(
    (p) => p.livenessState === 'OFFLINE' || p.livenessState === 'APP_CLOSED'
  ).length;
  const gpsOffCount = alivePlayers.filter((p) => p.livenessState === 'GPS_OFF').length;
  const waveActive = Boolean(
    gameState.activeWave?.status === 'ACTIVE' &&
      nowMs <= gameState.activeWave.endsAtMs
  );

  // 1. Sector Heat Bars (mask counts < 2 as '< 2' to protect lone campers!)
  const sectorCounts = new Map<string, number>();
  for (const p of alivePlayers) {
    if (p.lastSectorId) {
      sectorCounts.set(p.lastSectorId, (sectorCounts.get(p.lastSectorId) ?? 0) + 1);
    }
  }
  const sectorHeat: CastSectorHeatRow[] = sectors.map((s) => {
    const cnt = sectorCounts.get(s.id) ?? 0;
    return {
      sectorId: s.id,
      name: s.name,
      status: s.status,
      countDisplay: cnt < 2 ? '< 2' : String(cnt),
      isHot: cnt >= 4,
    };
  });

  // 2. Proximity Summary (Dark-Phase Suppression + Coarse Bands + Crowd Guard!)
  const allowProximity =
    waveActive ||
    gameState.phase === 'FINALE_1V1' ||
    cfg.allowDarkPhaseProximityCues ||
    demoBurstActive;

  let closestMeters: number | null = null;
  let closestSectorId: string | null = null;
  let activeHotPairsCount = 0;
  let sampledPairs = 0;

  if (allowProximity) {
    for (const h of alivePlayers) {
      if (!h.targetId || h.isRestricted || h.gpsSpoofFlagged) continue;
      if (h.safeZoneExemptUntilMs && h.safeZoneExemptUntilMs > nowMs) continue;
      const t = byId.get(h.targetId);
      if (!t || t.status !== 'ALIVE' || t.isRestricted || t.gpsSpoofFlagged) continue;
      if (t.safeZoneExemptUntilMs && t.safeZoneExemptUntilMs > nowMs) continue;

      const hl = locById.get(h.playerId);
      const tl = locById.get(t.playerId);
      if (!hl || !tl || hl.accuracyMeters > 30 || tl.accuracyMeters > 30) continue;

      sampledPairs++;
      const dist = haversineMeters(hl, tl);
      if (dist <= 60) {
        activeHotPairsCount++;
        if (closestMeters === null || dist < closestMeters) {
          closestMeters = dist;
          closestSectorId = t.lastSectorId ?? h.lastSectorId ?? null;
        }
      }
    }
  }

  const band = closestMeters !== null ? coarseBand(closestMeters) : null;
  const proximitySummary: CastProximitySummary = !allowProximity
    ? { suppressedReason: 'DARK_PHASE', closestBand: null, activeHotPairsCount: 0 }
    : demoBurstActive && activeHotPairsCount === 0
      ? { suppressedReason: 'NONE', closestBand: '<15m', activeHotPairsCount: 3 }
      : sampledPairs === 0
        ? { suppressedReason: 'LOW_GPS_SAMPLE', closestBand: null, activeHotPairsCount: 0 }
        : { suppressedReason: 'NONE', closestBand: band, activeHotPairsCount };

  // 3. Build Drama Cue Cards
  const cues: CasterCueCard[] = [];
  const pushCue = (c: Omit<CasterCueCard, 'createdAtMs' | 'expiresAtMs' | 'status'>) => {
    if (dismissedSet.has(c.id)) return;
    const cd = cooldowns[c.dedupeKey];
    if (cd && cd > nowMs) return;
    cues.push({
      ...c,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + 120_000,
      status: 'ACTIVE',
    });
  };

  // FINALE_1V1 Duel Cue
  if (gameState.phase === 'FINALE_1V1') {
    const bandLabel = proximitySummary.closestBand ?? '30-60m';
    pushCue({
      id: `finale-${Math.floor(nowMs / 60_000)}`,
      dedupeKey: 'finale-duel',
      category: 'FINALE',
      urgency: 'CRITICAL',
      headline: `1v1 FINALE — ${bandLabel === '<15m' ? 'UNDER 15M' : bandLabel.toUpperCase()}`,
      readAloudScript: hi
        ? `Aakhiri do players bache hain — beech mein sirf ${bandLabel} ka faasla! Crowd, keep eyes on the hub!`
        : `Two operatives left for the crown — gap is ${bandLabel}. All eyes on the Main Ground Hub!`,
      displayBannerText: 'FINAL 1v1 SHOWDOWN — EYES ON THE HUB',
      safeToBroadcast: true,
    });
  }

  // PROXIMITY Cue (strict crowd guard on sector naming!)
  if (
    proximitySummary.suppressedReason === 'NONE' &&
    proximitySummary.activeHotPairsCount > 0 &&
    proximitySummary.closestBand
  ) {
    const targetSectorCount = closestSectorId ? sectorCounts.get(closestSectorId) ?? 0 : 0;
    const sectorObj = closestSectorId ? sectors.find((s) => s.id === closestSectorId) : undefined;
    const allowSectorName = Boolean(
      sectorObj && targetSectorCount >= cfg.minPlayersInSectorForCallout
    );
    const placePhrase = allowSectorName
      ? `near ${sectorObj!.name}`
      : 'somewhere on the active grounds';
    const bandText =
      proximitySummary.closestBand === '<15m'
        ? 'under 15 meters'
        : proximitySummary.closestBand === '15-30m'
          ? '15 to 30 meters'
          : '30 to 60 meters';

    pushCue({
      id: `prox-${proximitySummary.closestBand}-${Math.floor(nowMs / 60_000)}`,
      dedupeKey: `prox-${proximitySummary.closestBand}`,
      category: 'PROXIMITY',
      urgency: proximitySummary.closestBand === '<15m' ? 'CRITICAL' : 'HIGH',
      headline: `${proximitySummary.activeHotPairsCount} HOT PAIR(S) • ${proximitySummary.closestBand.toUpperCase()}`,
      readAloudScript: hi
        ? `Kisi ke peeche sirf ${bandText} ka gap hai ${placePhrase}! ${proximitySummary.activeHotPairsCount} active hunts close hain!`
        : `${proximitySummary.activeHotPairsCount} active hunter(s) are closing within ${bandText} ${placePhrase} right now!`,
      displayBannerText: `HIGH TENSION — HUNTERS WITHIN ${bandText.toUpperCase()}`,
      sectorLabel: allowSectorName ? sectorObj!.name : undefined,
      safeToBroadcast: true,
    });
  }

  // WAVE Cue
  if (waveActive && gameState.activeWave) {
    pushCue({
      id: `wave-live-${gameState.activeWave.waveNumber}`,
      dedupeKey: `wave-live-${gameState.activeWave.waveNumber}`,
      category: 'WAVE',
      urgency: 'HIGH',
      headline: `BLACKOUT WAVE #${gameState.activeWave.waveNumber} LIVE`,
      readAloudScript: hi
        ? `Blackout Wave ${gameState.activeWave.waveNumber} live ho gayi hai! Sabke targets radar par dikh rahe hain — keep moving!`
        : `Blackout Wave ${gameState.activeWave.waveNumber} is live — every hunter's radar just lit up. Keep moving!`,
      displayBannerText: `WAVE #${gameState.activeWave.waveNumber} LIVE — KEEP MOVING`,
      safeToBroadcast: true,
    });
  }

  // ELIMINATION Milestone Cue
  const eliminationsLast5Min = recentEvents.filter(
    (ev) => ev.type === 'ELIMINATION' && nowMs - ev.timestampMs <= 300_000
  ).length;
  if (gameState.totalEliminations === 1) {
    pushCue({
      id: 'milestone-first-blood',
      dedupeKey: 'milestone-first-blood',
      category: 'ELIMINATION',
      urgency: 'HIGH',
      headline: 'FIRST ELIMINATION CONFIRMED',
      readAloudScript: 'First elimination of the match is confirmed! The loop just contracted.',
      displayBannerText: 'FIRST ELIMINATION CONFIRMED',
      safeToBroadcast: true,
    });
  } else if (alivePlayers.length === 10) {
    pushCue({
      id: 'milestone-top-10',
      dedupeKey: 'milestone-top-10',
      category: 'ELIMINATION',
      urgency: 'HIGH',
      headline: 'SINGLE DIGITS — TOP 10 LEFT',
      readAloudScript: 'Only 10 operatives remain inside the loop! We are entering the endgame.',
      displayBannerText: 'TOP 10 OPERATIVES REMAIN',
      safeToBroadcast: true,
    });
  }

  // HOT SECTOR Cue (>= 4 operatives)
  const hotSector = sectorHeat.find((s) => s.isHot && s.status !== 'LOCKED');
  if (hotSector) {
    pushCue({
      id: `sector-hot-${hotSector.sectorId}`,
      dedupeKey: `sector-hot-${hotSector.sectorId}`,
      category: 'SECTOR',
      urgency: 'MEDIUM',
      headline: `HOTSPOT: ${hotSector.name.toUpperCase()}`,
      readAloudScript: `Heavy movement in ${hotSector.name} — ${hotSector.countDisplay} operatives packed inside!`,
      safeToBroadcast: false,
    });
  }

  // STREAK Cue (anonymized by default!)
  const topHunterDoc = [...alivePlayers].sort((a, b) => b.tagsCount - a.tagsCount)[0];
  const topStreakTags = topHunterDoc?.tagsCount ?? 0;
  if (topStreakTags >= 2) {
    const label = cfg.castAllowNamedStreaks && topHunterDoc
      ? topHunterDoc.displayName
      : 'An unnamed operative';
    pushCue({
      id: `streak-${topStreakTags}`,
      dedupeKey: `streak-${topStreakTags}`,
      category: 'STREAK',
      urgency: 'MEDIUM',
      headline: `TOP STREAK: ${topStreakTags} TAGS`,
      readAloudScript: `${label} is sitting on ${topStreakTags} verified tags and running hot!`,
      safeToBroadcast: false,
    });
  }

  // ZONE_ALERT Cue
  if (activeRestrictedCount > 0) {
    pushCue({
      id: `zone-lock-${activeRestrictedCount}`,
      dedupeKey: 'zone-lock-alert',
      category: 'ZONE_ALERT',
      urgency: 'HIGH',
      headline: `${activeRestrictedCount} OPERATIVE(S) RESTRICTED`,
      readAloudScript:
        'Event Control just locked an operative in a Red Zone — respect all campus boundaries!',
      displayBannerText: 'RESPECT ALL RED ZONES & NO-ENTRY BOUNDARIES',
      safeToBroadcast: true,
    });
  }

  // Quiet-lull REMINDER cue (only when no CRITICAL/HIGH cues exist)
  const hasHigh = cues.some((c) => c.urgency === 'CRITICAL' || c.urgency === 'HIGH');
  if (!hasHigh) {
    pushCue({
      id: 'reminder-back-qr',
      dedupeKey: 'reminder-back-qr',
      category: 'REMINDER',
      urgency: 'LOW',
      headline: 'FAIR PLAY & BACK QR CHECK',
      readAloudScript:
        'Quick reminder: keep your A5 back QR placard flat and unobstructed, zero wall-pinning, zero running, and ask a Marshal for a 10-minute break exemption.',
      displayBannerText: 'Keep A5 back QR flat & clear',
      safeToBroadcast: true,
    });
  }

  cues.sort((a, b) => URGENCY_RANK[b.urgency] - URGENCY_RANK[a.urgency]);

  // CEREMONY slides strictly when ENDED
  const ceremonySlides =
    gameState.phase === 'ENDED' && awardsSummary
      ? buildCeremonySlides(awardsSummary)
      : undefined;

  return {
    phase: gameState.phase,
    serverNowMs: nowMs,
    phaseEndsAtMs: gameState.phaseEndsAtMs,
    nextWaveScheduledAtMs: gameState.nextWaveScheduledAtMs ?? null,
    activeWave: gameState.activeWave
      ? {
          waveNumber: gameState.activeWave.waveNumber,
          status: gameState.activeWave.status,
          startedAtMs: gameState.activeWave.startedAtMs,
          endsAtMs: gameState.activeWave.endsAtMs,
          requiresCheckpointScan: gameState.activeWave.requiresCheckpointScan !== false,
        }
      : null,
    aliveCount: alivePlayers.length,
    totalCheckedIn: gameState.totalCheckedIn,
    eliminationsLast5Min,
    activeRestrictedCount,
    offlineCount,
    gpsOffCount,
    topStreakTags,
    proximitySummary,
    sectorHeat,
    cues: cues.slice(0, 8),
    spokenHistory: spokenHistory.slice(0, 5),
    ceremonySlides,
    recentSafeFeed: recentEvents.slice(0, 8).map((ev) => ({
      id: ev.id,
      message: ev.message,
      timestampMs: ev.timestampMs,
    })),
    casterHinglishFlavor: cfg.casterHinglishFlavor,
    permissions: {
      canTriggerDisplayBanners: cfg.casterCanTriggerDisplayBanners || isAdmin,
      canTriggerWaves: cfg.casterCanTriggerWaves || isAdmin,
      isAdmin,
    },
  };
}
