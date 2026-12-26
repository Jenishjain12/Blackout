// ==============================================================================
// BLACKOUT // SERVER-SIDE FIRESTORE HELPERS & TRANSACTION SYNC
// Used exclusively by Next.js Route Handlers via firebase-admin.
// ==============================================================================

import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  DEFAULT_GAME_ID,
  DEFAULT_SAFE_ZONES,
  DEFAULT_SECTORS,
  GAME_STATE_DOC_ID,
} from '@/lib/constants';
import {
  buildLeaderboard,
  computeWinners,
  formatPublicCode,
  generateQrToken,
  generateRotatingWaveCode,
} from '@/lib/game-engine';
import { buildPlayerPrivatePassView } from '@/lib/pass-engine';
import { getInitials } from '@/lib/cn';
import {
  CACHE_KEYS,
  getOrLoadCached,
  invalidateCache,
  TTL_CONFIG_MS,
  TTL_GAME_STATE_MS,
} from '@/lib/ttl-cache';
import type {
  AuditLogDoc,
  CheckpointDoc,
  GameStatePublic,
  PlayerAdminDoc,
  PlayerPrivateDoc,
  PublicEventDoc,
  SectorDoc,
} from '@/types/game';

export function gameStateRef(): DocumentReference {
  return getAdminDb().collection('game_state').doc(GAME_STATE_DOC_ID);
}

export function defaultGameState(nowMs = Date.now()): GameStatePublic {
  return {
    gameId: DEFAULT_GAME_ID,
    title: 'BLACKOUT // PRAVAH 2027',
    subtitle: 'SKIT JAIPUR • STEALTH ELIMINATION',
    phase: 'LOBBY',
    previousPhase: null,
    gameMode: 'FREE_FOR_ALL',
    eliminationMode: 'PHOTO_TAG',
    phaseStartedAtMs: nowMs,
    phaseEndsAtMs: null,
    gameStartedAtMs: null,
    gameEndedAtMs: null,
    activeWave: null,
    aliveCount: 0,
    totalCheckedIn: 0,
    totalRegistered: 0,
    totalEliminations: 0,
    attributionMode: 'ANONYMIZED',
    showLeaderboardNames: false,
    postGameRevealUnlocked: false,
    announcement: null,
    winnerPlayerId: null,
    winnerDisplayName: null,
    topHunterPlayerIds: [],
    topHunterDisplayNames: [],
    topHunterTags: 0,
    safeZones: DEFAULT_SAFE_ZONES,
    leaderboard: [],
    lastEventSectorId: null,
    lastEventAtMs: null,
    serverTimeMs: nowMs,
    updatedAtMs: nowMs,
  };
}

export async function getOrInitGameState(): Promise<GameStatePublic> {
  const ref = gameStateRef();
  const snap = await ref.get();
  if (snap.exists) {
    return snap.data() as GameStatePublic;
  }
  const initial = defaultGameState();
  await ref.set(initial);
  await ensureDefaultSectorsAndCheckpoints();
  return initial;
}

/**
 * Short-TTL (5s) read-only cached `game_state/current` strictly for
 * non-transactional hot endpoints (`/api/play/location`, `/api/play/target-location`).
 * Never use inside Firestore transactions or mutations!
 */
export async function getCachedGameState(): Promise<GameStatePublic> {
  return getOrLoadCached(CACHE_KEYS.GAME_STATE, TTL_GAME_STATE_MS, () =>
    getOrInitGameState()
  );
}

export async function ensureDefaultSectorsAndCheckpoints(): Promise<SectorDoc[]> {
  const db = getAdminDb();
  const sectorsSnap = await db.collection('sectors').get();
  if (!sectorsSnap.empty) {
    return sectorsSnap.docs
      .map((d) => d.data() as SectorDoc)
      .sort((a, b) => a.order - b.order);
  }

  const batch = db.batch();
  const nowMs = Date.now();
  for (const sector of DEFAULT_SECTORS) {
    batch.set(db.collection('sectors').doc(sector.id), sector);
    const chkRef = db.collection('checkpoints').doc(`chk-${sector.id}`);
    const checkpoint: CheckpointDoc = {
      checkpointId: `chk-${sector.id}`,
      label: `${sector.name} Poster`,
      sectorId: sector.id,
      sectorName: sector.name,
      qrToken: generateQrToken(),
      rotatingCode: generateRotatingWaveCode(),
      active: true,
      createdAtMs: nowMs,
    };
    batch.set(chkRef, checkpoint);
  }
  await batch.commit();
  return DEFAULT_SECTORS;
}

export async function getSectorMap(): Promise<Map<string, SectorDoc>> {
  return getOrLoadCached(CACHE_KEYS.SECTORS, TTL_CONFIG_MS, async () => {
    const sectors = await ensureDefaultSectorsAndCheckpoints();
    const map = new Map<string, SectorDoc>();
    for (const s of sectors) {
      map.set(s.id, s);
    }
    return map;
  });
}

export function invalidateServerGameCaches(): void {
  invalidateCache(CACHE_KEYS.SECTORS);
  invalidateCache(CACHE_KEYS.GAME_STATE);
}

/**
 * Builds the strictly sanitized `players_private/{uid}` payload.
 * INVARIANT: NEVER includes `hunterId`, `qrToken`, `backupCode`, or other players' IDs.
 */
export function composePlayerPrivateDoc(input: {
  player: PlayerAdminDoc;
  target: PlayerAdminDoc | null;
  hunterNameForReveal: string | null;
  sectorMap: Map<string, SectorDoc>;
  gameState: Pick<
    GameStatePublic,
    | 'phase'
    | 'pauseMode'
    | 'intermissionState'
    | 'passConfig'
    | 'gameStartedAtMs'
    | 'gameEndedAtMs'
    | 'attributionMode'
    | 'postGameRevealUnlocked'
  >;
  activeDisputeId?: string | null;
  nowMs?: number;
}): PlayerPrivateDoc {
  const {
    player,
    target,
    hunterNameForReveal,
    sectorMap,
    gameState,
    activeDisputeId = null,
    nowMs = Date.now(),
  } = input;

  const currentSectorName = player.lastSectorId
    ? sectorMap.get(player.lastSectorId)?.name ?? null
    : null;

  let targetView: PlayerPrivateDoc['target'] = null;
  const sealedForR2 =
    gameState.phase === 'PAUSED' &&
    gameState.pauseMode === 'INTERMISSION' &&
    Boolean(gameState.intermissionState?.stagedLoopReady);
  if (player.status === 'ALIVE' && sealedForR2) {
    targetView = {
      displayName: 'ROUND 2 CONTRACT SEALED',
      publicCode: 'SEALED',
      branch: '',
      year: '',
      avatarInitials: 'R2',
      badgeNumber: 0,
      lastKnownPing: null,
      sealed: true,
      sealedLabel: 'NEW ROUND 2 CONTRACT SEALED — UNLOCKS AT DISPATCH',
    };
  } else if (player.status === 'ALIVE' && target) {
    const pingSectorName = target.lastSectorId
      ? sectorMap.get(target.lastSectorId)?.name ?? 'Sector Unreported — Last Active Near Check-In'
      : 'Sector Unreported — Last Active Near Check-In';

    targetView = {
      displayName: target.displayName,
      publicCode: target.publicCode || formatPublicCode(target.badgeNumber),
      branch: target.branch,
      year: target.year,
      avatarInitials: getInitials(target.displayName),
      badgeNumber: target.badgeNumber,
      lastKnownPing: target.isPingExposed
        ? {
            sectorId: target.lastSectorId,
            sectorName: pingSectorName,
            pingedAtMs: target.exposedAtMs ?? nowMs,
            reason: 'MISSED_WAVE',
          }
        : null,
    };
  }

  const startRef = gameState.gameStartedAtMs ?? player.checkedInAtMs ?? player.createdAtMs;
  const endRef =
    player.status === 'ELIMINATED' || player.status === 'DISQUALIFIED'
      ? player.eliminatedAtMs ?? nowMs
      : gameState.phase === 'ENDED'
        ? gameState.gameEndedAtMs ?? nowMs
        : nowMs;

  const survivalMinutes = Math.max(0, Math.round((endRef - startRef) / 60000));

  const revealEliminator =
    gameState.attributionMode === 'FULL' ||
    (gameState.phase === 'ENDED' && gameState.postGameRevealUnlocked);

  const showLineage = gameState.phase === 'ENDED' && gameState.postGameRevealUnlocked;

  const eliminationSectorName = player.eliminationSectorId
    ? sectorMap.get(player.eliminationSectorId)?.name ?? null
    : null;

  const eliminatedByLabel = revealEliminator
    ? player.eliminatedByName
    : player.status === 'DISQUALIFIED'
      ? player.eliminatedByName || 'Removed — Badge Compliance Violation'
      : null;

  const recap: PlayerPrivateDoc['recap'] =
    player.status === 'ELIMINATED' ||
    player.status === 'DISQUALIFIED' ||
    gameState.phase === 'ENDED'
      ? {
          survivalMinutes,
          eliminatedAtMs: player.eliminatedAtMs,
          eliminatedByName: eliminatedByLabel,
          eliminatedByRevealed:
            revealEliminator || player.status === 'DISQUALIFIED',
          eliminationSectorName,
          eliminationWaveNumber: player.eliminationWaveNumber,
          eliminationReason: player.eliminationMethod,
          eliminationZoneName: player.eliminationZoneName ?? null,
          eliminationAccuracyMeters: player.eliminationAccuracyMeters ?? null,
          finalRank: null,
          lineage: showLineage
            ? {
                hunterName: hunterNameForReveal ?? player.eliminatedByName ?? null,
                targetName: target?.displayName ?? null,
              }
            : null,
        }
      : null;

  // Strictly sanitized warning view — NEVER contains reporter ID, hunterId, or raw report note
  const activeWarning = player.activeWarning
    ? {
        warningId: player.activeWarning.reportId,
        strikeNumber: player.activeWarning.strikeNumber,
        reasonLabel: player.activeWarning.reasonLabel,
        message: player.activeWarning.message,
        issuedAtMs: player.activeWarning.issuedAtMs,
        requiresAck: player.activeWarning.requiresAck,
        acknowledgedAtMs: player.activeWarning.acknowledgedAtMs,
      }
    : null;

  const cooldownUntil =
    player.complianceReportCooldownUntilMs &&
    player.complianceReportCooldownUntilMs > nowMs
      ? player.complianceReportCooldownUntilMs
      : null;

  const canReportTarget =
    player.status === 'ALIVE' &&
    Boolean(player.targetId) &&
    (gameState.phase === 'OPEN_HUNT' ||
      gameState.phase === 'SHRINKING_ZONE' ||
      gameState.phase === 'FINALE_1V1') &&
    !cooldownUntil;

  return {
    playerId: player.playerId,
    badgeNumber: player.badgeNumber,
    publicCode: player.publicCode || formatPublicCode(player.badgeNumber),
    displayName: player.displayName,
    branch: player.branch,
    year: player.year,
    status: player.status,
    rulesAccepted: Boolean(player.rulesAcceptedAtMs),
    tagsCount: player.tagsCount,
    target: targetView,
    currentSectorId: player.lastSectorId,
    currentSectorName,
    lastCheckInWaveNumber: player.lastCheckInWaveNumber,
    isSelfPingExposed: player.isPingExposed,
    checkedInAtMs: player.checkedInAtMs,
    recap,
    activeDisputeId,
    codeLockoutUntilMs:
      player.codeLockoutUntilMs && player.codeLockoutUntilMs > nowMs
        ? player.codeLockoutUntilMs
        : null,
    badgeStrikes: player.badgeStrikes ?? 0,
    activeWarning,
    canReportTarget,
    complianceReportCooldownUntilMs: cooldownUntil,
    isRestricted: Boolean(player.isRestricted),
    restriction: player.restriction ?? null,
    restrictionCount: player.restrictionCount ?? 0,
    safeZoneExemptUntilMs:
      player.safeZoneExemptUntilMs && player.safeZoneExemptUntilMs > nowMs
        ? player.safeZoneExemptUntilMs
        : null,
    safeZoneExemptReason:
      player.safeZoneExemptUntilMs && player.safeZoneExemptUntilMs > nowMs
        ? player.safeZoneExemptReason ?? null
        : null,
    gpsConsentAccepted: Boolean(player.gpsConsentAcceptedAtMs),
    hunterViewTargetHold: target ? Boolean(target.isRestricted) : false,
    pass: buildPlayerPrivatePassView({ player, passConfig: gameState.passConfig }),
    updatedAtMs: nowMs,
  };
}

export function writePrivatePlayerInTx(
  tx: Transaction,
  payload: PlayerPrivateDoc,
  uid: string | null
): void {
  if (!uid) return;
  const ref = getAdminDb().collection('players_private').doc(uid);
  tx.set(ref, payload);
}

/**
 * Re-syncs a single player's `players_private/{uid}` doc outside a transaction.
 */
export async function syncSinglePlayerPrivate(
  player: PlayerAdminDoc,
  sectorMap?: Map<string, SectorDoc>,
  gameState?: GameStatePublic
): Promise<void> {
  if (!player.uid) return;
  const db = getAdminDb();
  const sMap = sectorMap ?? (await getSectorMap());
  const state = gameState ?? (await getOrInitGameState());

  let target: PlayerAdminDoc | null = null;
  if (player.targetId) {
    const tSnap = await db.collection('players_admin').doc(player.targetId).get();
    if (tSnap.exists) target = tSnap.data() as PlayerAdminDoc;
  }

  let hunterNameForReveal: string | null = null;
  if (state.phase === 'ENDED' && state.postGameRevealUnlocked && player.hunterId) {
    const hSnap = await db.collection('players_admin').doc(player.hunterId).get();
    if (hSnap.exists) hunterNameForReveal = (hSnap.data() as PlayerAdminDoc).displayName;
  }

  const priv = composePlayerPrivateDoc({
    player,
    target,
    hunterNameForReveal,
    sectorMap: sMap,
    gameState: state,
  });

  await db.collection('players_private').doc(player.uid).set(priv);
}

/**
 * Syncs ALL players' `players_private` docs (used after loop build, reveal unlock, or settings shift).
 */
export async function syncAllPlayersPrivate(
  gameState?: GameStatePublic
): Promise<void> {
  const db = getAdminDb();
  const state = gameState ?? (await getOrInitGameState());
  const sectorMap = await getSectorMap();
  const snap = await db.collection('players_admin').get();

  const byId = new Map<string, PlayerAdminDoc>();
  for (const doc of snap.docs) {
    byId.set(doc.id, doc.data() as PlayerAdminDoc);
  }

  // Commit in Firestore batches of 400
  let batch = db.batch();
  let count = 0;
  const nowMs = Date.now();

  for (const player of byId.values()) {
    if (!player.uid) continue;
    const target = player.targetId ? byId.get(player.targetId) ?? null : null;
    const hunterNameForReveal =
      state.phase === 'ENDED' && state.postGameRevealUnlocked && player.hunterId
        ? byId.get(player.hunterId)?.displayName ?? null
        : null;

    const priv = composePlayerPrivateDoc({
      player,
      target,
      hunterNameForReveal,
      sectorMap,
      gameState: state,
      nowMs,
    });
    batch.set(db.collection('players_private').doc(player.uid), priv);
    count++;
    if (count >= 400) {
      await batch.commit();
      batch = db.batch();
      count = 0;
    }
  }

  if (count > 0) {
    await batch.commit();
  }
}

/**
 * Recomputes public counts, leaderboard, and winners from authoritative `players_admin`.
 */
export async function recomputeAndUpdatePublicState(
  extraPatch?: Partial<GameStatePublic>
): Promise<GameStatePublic> {
  const db = getAdminDb();
  const state = await getOrInitGameState();
  const playersSnap = await db.collection('players_admin').get();
  const players = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);

  const aliveCount = players.filter((p) => p.status === 'ALIVE').length;
  const totalCheckedIn = players.filter(
    (p) =>
      p.status === 'CHECKED_IN' ||
      p.status === 'ALIVE' ||
      p.status === 'ELIMINATED' ||
      p.status === 'DISQUALIFIED'
  ).length;
  const totalEliminations = players.filter((p) => p.status === 'ELIMINATED').length;
  const totalRegistered = players.length;

  const mergedPhase = extraPatch?.phase ?? state.phase;
  const mergedShowNames = extraPatch?.showLeaderboardNames ?? state.showLeaderboardNames;

  const leaderboard = buildLeaderboard(players, mergedShowNames, 10);
  const winners = computeWinners(players);

  const nowMs = Date.now();
  const patch: Partial<GameStatePublic> = {
    aliveCount,
    totalCheckedIn,
    totalRegistered,
    totalEliminations,
    leaderboard,
    topHunterPlayerIds: winners.topHunterPlayerIds,
    topHunterDisplayNames: winners.topHunterDisplayNames,
    topHunterTags: winners.topHunterTags,
    ...(mergedPhase === 'ENDED'
      ? {
          winnerPlayerId: winners.winnerPlayerId,
          winnerDisplayName: winners.winnerDisplayName,
        }
      : {}),
    serverTimeMs: nowMs,
    updatedAtMs: nowMs,
    ...extraPatch,
  };

  await gameStateRef().set(patch, { merge: true });
  invalidateCache(CACHE_KEYS.GAME_STATE);
  return { ...state, ...patch };
}

export async function addPublicEvent(
  event: Omit<PublicEventDoc, 'id' | 'timestampMs'>,
  timestampMs = Date.now()
): Promise<string> {
  const ref = getAdminDb().collection('public_events').doc();
  const payload: PublicEventDoc = {
    id: ref.id,
    ...event,
    timestampMs,
  };
  await ref.set(payload);
  return ref.id;
}

export async function writeAuditLog(
  entry: Omit<AuditLogDoc, 'logId' | 'timestampMs'>,
  timestampMs = Date.now()
): Promise<string> {
  const ref = getAdminDb().collection('audit_log').doc();
  const payload: AuditLogDoc = {
    logId: ref.id,
    ...entry,
    timestampMs,
  };
  await ref.set(payload);
  return ref.id;
}

export async function getNextBadgeNumber(count = 1): Promise<number> {
  const snap = await getAdminDb()
    .collection('players_admin')
    .orderBy('badgeNumber', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return 1;
  const highest = (snap.docs[0].data() as PlayerAdminDoc).badgeNumber ?? 0;
  return highest + (count >= 1 ? 1 : 1);
}

export function apiErrorResponse(err: unknown, fallback = 'Unexpected server error.'): {
  message: string;
  status: number;
} {
  if (err instanceof Error) {
    return { message: err.message || fallback, status: 500 };
  }
  return { message: fallback, status: 500 };
}
