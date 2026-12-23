import { haversineMeters } from '@/lib/geo-math';
import { computeWinners, formatPublicCode } from '@/lib/game-engine';
import { TAG_ALLOWED_PHASES } from '@/lib/constants';
import type {
  AwardId,
  AwardRecord,
  AwardsSummaryDoc,
  CeremonySlide,
  EliminationMethod,
  GamePhase,
  GameStatePublic,
  PlayerAdminDoc,
  PlayerDossierPayload,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // TELEMETRY MICRO-AWARDS & DOSSIER ENGINE (PURE, UNIT-TESTABLE)
// Zero extra Firestore collections — piggybacks on existing writes!
// ==============================================================================

export const AWARD_META: Record<
  AwardId,
  { title: string; subtitle: string; accentHex: string }
> = {
  APEX_STRIKE: {
    title: 'APEX STRIKE',
    subtitle: 'Zero Warning — Fastest Verified Wave Tag',
    accentHex: '#DC2626',
  },
  MARATHONER: {
    title: 'MARATHONER',
    subtitle: 'Ground Covered — Longest Validated Distance',
    accentHex: '#D97706',
  },
  THE_GHOST: {
    title: 'THE GHOST',
    subtitle: 'Off the Grid — Longest Hidden Wave Streak',
    accentHex: '#10B981',
  },
  CLOSEST_CALL: {
    title: 'CLOSEST CALL',
    subtitle: "Hair's Breadth — Narrowest Survived Approach",
    accentHex: '#DC2626',
  },
  TOP_HUNTER: {
    title: 'TOP HUNTER',
    subtitle: 'Most Verified Eliminations',
    accentHex: '#D97706',
  },
  CHAMPION: {
    title: 'CHAMPION',
    subtitle: 'Last Operative Standing',
    accentHex: '#F4F4F5',
  },
};

export const CEREMONY_ORDER: AwardId[] = [
  'APEX_STRIKE',
  'MARATHONER',
  'THE_GHOST',
  'CLOSEST_CALL',
  'TOP_HUNTER',
  'CHAMPION',
];

/**
 * Validated outdoor distance delta accumulator.
 * Filters indoor drift (accuracy > 30m), stationary jitter (< 5m),
 * teleport/vehicle jumps (> 150m), restricted/exempt states, and non-hunt phases.
 */
export function computeValidatedDistanceDelta(input: {
  phase: GamePhase;
  isRestricted: boolean;
  isExempt: boolean;
  accuracyMeters: number;
  isTeleportSuspicious: boolean;
  prev: { lat: number; lng: number; atMs: number } | null;
  next: { lat: number; lng: number; atMs: number };
}): { accepted: boolean; deltaMeters: number } {
  const { phase, isRestricted, isExempt, accuracyMeters, isTeleportSuspicious, prev, next } = input;
  if (!TAG_ALLOWED_PHASES.has(phase)) return { accepted: false, deltaMeters: 0 };
  if (isRestricted || isExempt) return { accepted: false, deltaMeters: 0 };
  if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0 || accuracyMeters > 30) {
    return { accepted: false, deltaMeters: 0 };
  }
  if (isTeleportSuspicious) return { accepted: false, deltaMeters: 0 };
  if (!prev) return { accepted: true, deltaMeters: 0 };

  const dtSec = (next.atMs - prev.atMs) / 1000;
  if (dtSec < 4) return { accepted: false, deltaMeters: 0 };

  const dist = haversineMeters(prev, next);
  if (dist < 5 || dist > 150) {
    return { accepted: false, deltaMeters: 0 };
  }
  return { accepted: true, deltaMeters: Math.round(dist * 10) / 10 };
}

/**
 * Pure helper evaluating a player's Ghost streak step at wave close.
 */
export function computeWaveGhostStep(input: {
  currentStreak: number;
  maxStreak: number;
  totalGhostWaves: number;
  minHunterDistanceMeters: number | null;
  ghostMinDistanceMeters: number;
  playerMovedMetersInWave?: number;
}): {
  ghostWaveStreak: number;
  maxGhostWaveStreak: number;
  ghostTotalWaves: number;
} {
  const {
    currentStreak,
    maxStreak,
    totalGhostWaves,
    minHunterDistanceMeters,
    ghostMinDistanceMeters,
    playerMovedMetersInWave = 0,
  } = input;

  const stayedGhost =
    minHunterDistanceMeters !== null
      ? minHunterDistanceMeters >= ghostMinDistanceMeters
      : playerMovedMetersInWave >= ghostMinDistanceMeters;

  if (stayedGhost) {
    const nextStreak = currentStreak + 1;
    return {
      ghostWaveStreak: nextStreak,
      maxGhostWaveStreak: Math.max(maxStreak, nextStreak),
      ghostTotalWaves: totalGhostWaves + 1,
    };
  }
  return {
    ghostWaveStreak: 0,
    maxGhostWaveStreak: maxStreak,
    ghostTotalWaves: totalGhostWaves,
  };
}

/**
 * Pure check for whether a verified tag qualifies for `APEX_STRIKE`.
 */
export function qualifiesForApexStrike(input: {
  method: EliminationMethod;
  waveStartedAtMs: number | null;
  waveEndsAtMs: number | null;
  tagAtMs: number;
}): { qualifies: boolean; elapsedSeconds: number | null } {
  const { method, waveStartedAtMs, waveEndsAtMs, tagAtMs } = input;
  if (method !== 'QR' && method !== 'CODE' && method !== 'MARSHAL_MANUAL') {
    return { qualifies: false, elapsedSeconds: null };
  }
  if (!waveStartedAtMs || !waveEndsAtMs) {
    return { qualifies: false, elapsedSeconds: null };
  }
  if (tagAtMs < waveStartedAtMs || tagAtMs > waveEndsAtMs) {
    return { qualifies: false, elapsedSeconds: null };
  }
  const elapsedSec = Math.max(1, Math.round(((tagAtMs - waveStartedAtMs) / 1000) * 10) / 10);
  // Skip anomalous <3s instant-unlock tags
  if (elapsedSec < 3) {
    return { qualifies: false, elapsedSeconds: null };
  }
  return { qualifies: true, elapsedSeconds: elapsedSec };
}

function emptyAward(awardId: AwardId): AwardRecord {
  const meta = AWARD_META[awardId];
  return {
    awardId,
    title: meta.title,
    subtitle: meta.subtitle,
    accentHex: meta.accentHex,
    winnerPlayerId: null,
    winnerPublicCode: null,
    winnerDisplayName: null,
    winnerBranchYear: null,
    metricValueFormatted: '—',
    metricContext: null,
    isManualOverride: false,
    runnerUpSummary: null,
  };
}

function toWinnerFields(
  p: PlayerAdminDoc | undefined,
  metricValueFormatted: string,
  metricContext: string | null = null
) {
  if (!p) {
    return {
      winnerPlayerId: null,
      winnerPublicCode: null,
      winnerDisplayName: null,
      winnerBranchYear: null,
      metricValueFormatted: '—',
      metricContext: null,
    };
  }
  return {
    winnerPlayerId: p.playerId,
    winnerPublicCode: p.publicCode || formatPublicCode(p.badgeNumber),
    winnerDisplayName: p.displayName,
    winnerBranchYear: `${p.branch} • ${p.year} YR`,
    metricValueFormatted,
    metricContext,
  };
}

/**
 * Pure deterministic Micro-Awards computer with spoof, collusion & eligibility guards.
 */
export function computeMicroAwards(input: {
  players: PlayerAdminDoc[];
  minMarathonMeters?: number;
  existingOverrides?: Partial<Record<AwardId, AwardRecord>>;
  nowMs?: number;
}): AwardsSummaryDoc {
  const { players, minMarathonMeters = 200, existingOverrides = {}, nowMs = Date.now() } = input;
  const winners = computeWinners(players);
  const byId = new Map(players.map((p) => [p.playerId, p]));

  const isGpsEligible = (p: PlayerAdminDoc) =>
    !p.gpsSpoofFlagged &&
    !p.excludeFromMicroAwards &&
    p.eliminationMethod !== 'ADMIN_DQ';

  // 1. CHAMPION
  const champDoc = winners.winnerPlayerId ? byId.get(winners.winnerPlayerId) : undefined;
  const champion: AwardRecord = {
    ...emptyAward('CHAMPION'),
    ...toWinnerFields(
      champDoc,
      champDoc ? `${String(champDoc.tagsCount).padStart(2, '0')} TAGS` : '—',
      'Last Operative Standing'
    ),
  };

  // 2. TOP HUNTER (honors existing `ineligibleForTopHunter`)
  const thId = winners.topHunterPlayerIds[0];
  const thDoc = thId ? byId.get(thId) : undefined;
  const topHunterCandidates = players
    .filter((p) => !p.ineligibleForTopHunter && p.tagsCount > 0)
    .sort((a, b) => b.tagsCount - a.tagsCount || (a.lastTagAtMs ?? Infinity) - (b.lastTagAtMs ?? Infinity));
  const thRunner = topHunterCandidates[1];
  const topHunter: AwardRecord = {
    ...emptyAward('TOP_HUNTER'),
    ...toWinnerFields(
      thDoc,
      thDoc ? `${String(thDoc.tagsCount).padStart(2, '0')} TAGS` : '—',
      thDoc ? 'Most Verified Eliminations' : null
    ),
    runnerUpSummary: thRunner
      ? {
          publicCode: thRunner.publicCode || formatPublicCode(thRunner.badgeNumber),
          displayName: thRunner.displayName,
          metricValueFormatted: `${String(thRunner.tagsCount).padStart(2, '0')} TAGS`,
        }
      : null,
  };

  // 3. CLOSEST CALL (escaped target!)
  const closestCandidates = players
    .filter(
      (p) =>
        isGpsEligible(p) &&
        p.closestHunterApproach &&
        p.closestHunterApproach.meters >= 0.5
    )
    .sort((a, b) => {
      const dm = a.closestHunterApproach!.meters - b.closestHunterApproach!.meters;
      if (dm !== 0) return dm;
      const dw = (b.wavesSurvivedCount ?? 0) - (a.wavesSurvivedCount ?? 0);
      if (dw !== 0) return dw;
      return b.tagsCount - a.tagsCount;
    });
  const ccWin = closestCandidates[0];
  const ccRun = closestCandidates[1];
  const closestCall: AwardRecord = {
    ...emptyAward('CLOSEST_CALL'),
    ...toWinnerFields(
      ccWin,
      ccWin ? `${ccWin.closestHunterApproach!.meters.toFixed(1)} M` : '—',
      ccWin
        ? `Wave #${ccWin.closestHunterApproach!.waveNumber}${ccWin.closestHunterApproach!.sectorName ? ` • ${ccWin.closestHunterApproach!.sectorName}` : ''}`
        : null
    ),
    runnerUpSummary: ccRun
      ? {
          publicCode: ccRun.publicCode || formatPublicCode(ccRun.badgeNumber),
          displayName: ccRun.displayName,
          metricValueFormatted: `${ccRun.closestHunterApproach!.meters.toFixed(1)} M`,
        }
      : null,
  };

  // 4. THE GHOST
  const ghostCandidates = players
    .filter((p) => isGpsEligible(p) && (p.maxGhostWaveStreak ?? 0) >= 1)
    .sort((a, b) => {
      const ds = (b.maxGhostWaveStreak ?? 0) - (a.maxGhostWaveStreak ?? 0);
      if (ds !== 0) return ds;
      const dt = (b.ghostTotalWaves ?? 0) - (a.ghostTotalWaves ?? 0);
      if (dt !== 0) return dt;
      return (b.totalDistanceMeters ?? 0) - (a.totalDistanceMeters ?? 0);
    });
  const ghWin = ghostCandidates[0];
  const ghRun = ghostCandidates[1];
  const theGhost: AwardRecord = {
    ...emptyAward('THE_GHOST'),
    ...toWinnerFields(
      ghWin,
      ghWin ? `${ghWin.maxGhostWaveStreak} WAVES` : '—',
      ghWin ? `${ghWin.ghostTotalWaves ?? ghWin.maxGhostWaveStreak} Total Hidden Waves` : null
    ),
    runnerUpSummary: ghRun
      ? {
          publicCode: ghRun.publicCode || formatPublicCode(ghRun.badgeNumber),
          displayName: ghRun.displayName,
          metricValueFormatted: `${ghRun.maxGhostWaveStreak} WAVES`,
        }
      : null,
  };

  // 5. MARATHONER
  const marCandidates = players
    .filter((p) => isGpsEligible(p) && (p.totalDistanceMeters ?? 0) >= minMarathonMeters)
    .sort((a, b) => {
      const dd = (b.totalDistanceMeters ?? 0) - (a.totalDistanceMeters ?? 0);
      if (dd !== 0) return dd;
      return (b.wavesSurvivedCount ?? 0) - (a.wavesSurvivedCount ?? 0);
    });
  const maWin = marCandidates[0];
  const maRun = marCandidates[1];
  const marathoner: AwardRecord = {
    ...emptyAward('MARATHONER'),
    ...toWinnerFields(
      maWin,
      maWin ? `${((maWin.totalDistanceMeters ?? 0) / 1000).toFixed(1)} KM` : '—',
      maWin ? `${Math.round(maWin.totalDistanceMeters ?? 0)}m Validated On Foot` : null
    ),
    runnerUpSummary: maRun
      ? {
          publicCode: maRun.publicCode || formatPublicCode(maRun.badgeNumber),
          displayName: maRun.displayName,
          metricValueFormatted: `${((maRun.totalDistanceMeters ?? 0) / 1000).toFixed(1)} KM`,
        }
      : null,
  };

  // 6. APEX STRIKE
  const apexCandidates = players
    .filter(
      (p) =>
        !p.ineligibleForTopHunter &&
        !p.excludeFromMicroAwards &&
        p.fastestWaveTagSeconds !== null &&
        p.fastestWaveTagSeconds !== undefined &&
        p.fastestWaveTagSeconds >= 3
    )
    .sort((a, b) => {
      const df = (a.fastestWaveTagSeconds ?? Infinity) - (b.fastestWaveTagSeconds ?? Infinity);
      if (df !== 0) return df;
      return b.tagsCount - a.tagsCount;
    });
  const apWin = apexCandidates[0];
  const apRun = apexCandidates[1];
  const apexStrike: AwardRecord = {
    ...emptyAward('APEX_STRIKE'),
    ...toWinnerFields(
      apWin,
      apWin ? `${apWin.fastestWaveTagSeconds!.toFixed(1)} S` : '—',
      apWin?.fastestWaveTagNumber ? `Wave #${apWin.fastestWaveTagNumber}` : null
    ),
    runnerUpSummary: apRun
      ? {
          publicCode: apRun.publicCode || formatPublicCode(apRun.badgeNumber),
          displayName: apRun.displayName,
          metricValueFormatted: `${apRun.fastestWaveTagSeconds!.toFixed(1)} S`,
        }
      : null,
  };

  const computed: Record<AwardId, AwardRecord> = {
    CHAMPION: champion,
    TOP_HUNTER: topHunter,
    CLOSEST_CALL: closestCall,
    THE_GHOST: theGhost,
    MARATHONER: marathoner,
    APEX_STRIKE: apexStrike,
  };

  // Preserve explicit manual Admin overrides
  for (const id of Object.keys(computed) as AwardId[]) {
    if (existingOverrides[id]?.isManualOverride) {
      computed[id] = existingOverrides[id]!;
    }
  }

  return {
    computedAtMs: nowMs,
    isFinalized: true,
    totalParticipants: players.length,
    awards: computed,
  };
}

/**
 * Computes a sleek deterministic archetype badge so EVERY player gets a card worth posting.
 */
export function resolvePrimaryBadge(input: {
  player: PlayerAdminDoc;
  earnedAwards: AwardId[];
  finalRank: number | null;
}): { id: string; label: string; accentHex: string } {
  const { player, earnedAwards, finalRank } = input;
  const priority: AwardId[] = [
    'CHAMPION',
    'TOP_HUNTER',
    'CLOSEST_CALL',
    'THE_GHOST',
    'MARATHONER',
    'APEX_STRIKE',
  ];
  for (const id of priority) {
    if (earnedAwards.includes(id)) {
      return {
        id,
        label: AWARD_META[id].title,
        accentHex: AWARD_META[id].accentHex,
      };
    }
  }
  if (finalRank !== null && finalRank <= 6) {
    return { id: 'FINALIST', label: 'FINALIST', accentHex: '#D97706' };
  }
  if ((player.wavesSurvivedCount ?? 0) >= 3 && player.tagsCount === 0) {
    return { id: 'PHANTOM', label: 'PHANTOM', accentHex: '#10B981' };
  }
  if (player.tagsCount >= 2) {
    return { id: 'TRACKER', label: 'TRACKER', accentHex: '#DC2626' };
  }
  if (player.tagsCount === 1) {
    return { id: 'HUNTER', label: 'HUNTER', accentHex: '#D97706' };
  }
  return { id: 'OPERATIVE', label: 'FIELD OPERATIVE', accentHex: '#F4F4F5' };
}

export function formatSurvivalDuration(ms: number): string {
  const totalMins = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}

/**
 * Strictly sanitizes a player's post-game dossier payload.
 * INVARIANT: NEVER includes hunterId, qrToken, backupCode, claimCode, lat, lng, rollOrRegNo.
 */
export function buildSanitizedDossier(input: {
  player: PlayerAdminDoc;
  allPlayers: PlayerAdminDoc[];
  gameState: GameStatePublic;
  awardsSummary: AwardsSummaryDoc | null;
  nowMs?: number;
}): PlayerDossierPayload {
  const { player, allPlayers, gameState, awardsSummary, nowMs = Date.now() } = input;
  const publicCode = player.publicCode || formatPublicCode(player.badgeNumber);

  // Rank: alive players rank at top, eliminated by latest elimination time
  const sorted = [...allPlayers].sort((a, b) => {
    if (a.status === 'ALIVE' && b.status !== 'ALIVE') return -1;
    if (b.status === 'ALIVE' && a.status !== 'ALIVE') return 1;
    if (a.status === 'ALIVE' && b.status === 'ALIVE') return b.tagsCount - a.tagsCount;
    return (b.eliminatedAtMs ?? 0) - (a.eliminatedAtMs ?? 0);
  });
  const rankIdx = sorted.findIndex((p) => p.playerId === player.playerId);
  const finalRank = rankIdx >= 0 ? rankIdx + 1 : null;

  const earnedAwardIds: AwardId[] = [];
  if (awardsSummary) {
    for (const id of Object.keys(awardsSummary.awards) as AwardId[]) {
      if (awardsSummary.awards[id]?.winnerPlayerId === player.playerId) {
        earnedAwardIds.push(id);
      }
    }
  } else if (player.microAwards?.length) {
    earnedAwardIds.push(...player.microAwards);
  }

  const startMs = gameState.gameStartedAtMs ?? player.checkedInAtMs ?? player.createdAtMs;
  const endMs =
    player.status === 'ELIMINATED' || player.status === 'DISQUALIFIED'
      ? player.eliminatedAtMs ?? nowMs
      : gameState.gameEndedAtMs ?? nowMs;

  const isChampion =
    gameState.phase === 'ENDED' && gameState.winnerPlayerId === player.playerId;

  const revealNames =
    gameState.attributionMode === 'FULL' ||
    (gameState.phase === 'ENDED' && gameState.postGameRevealUnlocked);

  let eliminatedByLabel: string | null = null;
  if (isChampion) {
    eliminatedByLabel = 'CHAMPION • LAST STANDING';
  } else if (player.eliminationMethod === 'SAFE_ZONE_VIOLATION') {
    eliminatedByLabel = 'OUT: SAFE ZONE VIOLATION';
  } else if (player.eliminationMethod === 'RED_ZONE_ELIMINATION') {
    eliminatedByLabel = 'OUT: RED ZONE VIOLATION';
  } else if (player.status === 'DISQUALIFIED') {
    eliminatedByLabel = 'OUT: DISQUALIFIED';
  } else if (player.status === 'ELIMINATED') {
    eliminatedByLabel = revealNames && player.eliminatedByName
      ? `OUT: ${player.eliminatedByName.toUpperCase()}`
      : `OUT: SIGNAL LOST${player.eliminationWaveNumber ? ` • WAVE #${player.eliminationWaveNumber}` : ''}`;
  }

  return {
    publicCode,
    displayName: player.displayName,
    branch: player.branch,
    year: player.year,
    status: isChampion
      ? 'CHAMPION'
      : player.status === 'ELIMINATED'
        ? 'ELIMINATED'
        : player.status === 'DISQUALIFIED'
          ? 'DISQUALIFIED'
          : 'SURVIVOR',
    primaryBadge: resolvePrimaryBadge({
      player,
      earnedAwards: earnedAwardIds,
      finalRank,
    }),
    earnedAwards: earnedAwardIds.map((id) => ({ id, label: AWARD_META[id].title })),
    finalRank,
    totalPlayers: allPlayers.length,
    survivalDurationFormatted: formatSurvivalDuration(Math.max(0, endMs - startMs)),
    tagsCount: player.tagsCount,
    distanceKmFormatted: `${((player.totalDistanceMeters ?? 0) / 1000).toFixed(1)} KM`,
    wavesSurvived: player.wavesSurvivedCount ?? 0,
    closestCallMetersFormatted: player.closestHunterApproach
      ? `${player.closestHunterApproach.meters.toFixed(1)}M`
      : null,
    fastestWaveStrikeSecondsFormatted:
      player.fastestWaveTagSeconds !== null && player.fastestWaveTagSeconds !== undefined
        ? `${player.fastestWaveTagSeconds.toFixed(1)}S`
        : null,
    eliminatedByLabel,
    storyHandleText: gameState.storyHandleText ?? '',
    storyEventLabel: gameState.storyEventLabel || 'PRAVAH 2027 • SKIT JAIPUR',
  };
}

export function buildCeremonySlides(summary: AwardsSummaryDoc): CeremonySlide[] {
  return CEREMONY_ORDER.map((id) => {
    const rec = summary.awards[id] ?? emptyAward(id);
    return {
      awardId: rec.awardId,
      title: rec.title,
      subtitle: rec.subtitle,
      accentHex: rec.accentHex,
      winnerPublicCode: rec.winnerPublicCode,
      winnerDisplayName: rec.winnerDisplayName,
      winnerBranchYear: rec.winnerBranchYear,
      metricValueFormatted: rec.metricValueFormatted,
      metricContext: rec.metricContext,
    };
  });
}
