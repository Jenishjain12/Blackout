import crypto from 'node:crypto';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  DEFAULT_GPS_SETTINGS,
  GPS_PRESET_CONFIG,
  REVEAL_EXPIRY_GRACE_MS,
  TAG_ALLOWED_PHASES,
} from '@/lib/constants';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import {
  evaluatePlayerZones,
  evaluateSafeZoneViolations,
  evaluateTeleportSpoof,
  type ZoneEvaluationResult,
} from '@/lib/geofence';
import {
  eliminateForSafeZone,
  handleDualFinalistZoneViolation,
  recordDeduplicatedSafeZoneLowAccAlert,
} from '@/lib/safe-zone-service';
import {
  CACHE_KEYS,
  getOrLoadCached,
  invalidateCache,
  TTL_CONFIG_MS,
} from '@/lib/ttl-cache';
import { sweepExpiredYellowZones } from '@/lib/yellow-zone-service';
import { getLocationStore } from '@/lib/location-store';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type {
  ActiveRevealSummary,
  GameStatePublic,
  GeoZoneDoc,
  GpsPublicConfig,
  GpsSettingsDoc,
  PlayerAdminDoc,
  PlayerLocationDoc,
  PlayerRestrictionInfo,
  RevealSnapshotDoc,
  RevealSnapshotPoint,
} from '@/types/game';

const GPS_SETTINGS_DOC_ID = 'current';

export function buildGpsPublicConfig(settings: GpsSettingsDoc): GpsPublicConfig {
  const preset = GPS_PRESET_CONFIG[settings.trackingPreset] ?? GPS_PRESET_CONFIG.SPARK_SAVER_60S;
  return {
    gpsEnabled: settings.gpsEnabled,
    trackingPreset: settings.trackingPreset,
    uploadIntervalSec: preset.uploadIntervalSec,
    minMoveMeters: preset.minMoveMeters,
    campusCenter: settings.campusCenter,
    hunterVisibilityMode: settings.hunterVisibilityMode,
    targetFuzzMeters: settings.targetFuzzMeters,
    waveRadarRefreshSeconds: settings.waveRadarRefreshSeconds ?? 10,
    waveAlsoShowsAnonymousCrowd: Boolean(settings.waveAlsoShowsAnonymousCrowd),
    waveEndLastPinGraceSeconds: settings.waveEndLastPinGraceSeconds ?? 0,
    safeZonePolicy: settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY',
    yellowZonesEnabled: settings.yellowZonesEnabled !== false,
    defaultYellowBufferMeters: settings.defaultYellowBufferMeters ?? 12,
    boundaryYellowBufferMeters: settings.boundaryYellowBufferMeters ?? 10,
    yellowTimerSeconds: settings.yellowTimerSeconds ?? 20,
    livenessWatchdogEnabled: settings.livenessWatchdogEnabled !== false,
    gpsOffTimeoutSeconds: settings.gpsOffTimeoutSeconds ?? 300,
    offlineTimeoutSeconds: settings.offlineTimeoutSeconds ?? 300,
    appClosedTimeoutSeconds: settings.appClosedTimeoutSeconds ?? 300,
    staleWarningAfterSeconds: settings.staleWarningAfterSeconds ?? 75,
  };
}

/**
 * Pure Wave-Only Manhunt visibility evaluator (unit-testable).
 * Strictly enforces hard server cutoff the millisecond `activeWave.endsAtMs + graceMs` passes!
 */
export function resolveTargetLocationMode(input: {
  callerStatus: PlayerAdminDoc['status'];
  callerRestricted: boolean;
  hunterVisibilityMode: GpsSettingsDoc['hunterVisibilityMode'];
  activeWave: {
    status: 'ACTIVE' | 'CLOSED';
    startedAtMs?: number;
    endsAtMs: number;
    waveNumber: number;
  } | null;
  waveEndLastPinGraceSeconds: number;
  nowMs: number;
}): {
  mode: 'HIDDEN_RESTRICTED' | 'HIDDEN_DARK' | 'LIVE_TARGET_WAVE' | 'LIVE_TARGET' | 'SECTOR_PING_ONLY';
  waveActive: boolean;
  waveNumber: number | null;
  waveEndsAtMs: number | null;
} {
  const {
    callerStatus,
    callerRestricted,
    hunterVisibilityMode,
    activeWave,
    waveEndLastPinGraceSeconds,
    nowMs,
  } = input;

  if (callerStatus !== 'ALIVE' || callerRestricted) {
    return { mode: 'HIDDEN_RESTRICTED', waveActive: false, waveNumber: null, waveEndsAtMs: null };
  }

  const graceMs = Math.max(0, waveEndLastPinGraceSeconds) * 1000;
  // Strictly stay dark during pre-roll (nowMs < startedAtMs) and after wave end!
  const startedYet =
    activeWave && typeof activeWave.startedAtMs === 'number'
      ? nowMs >= activeWave.startedAtMs
      : true;
  const waveLive = Boolean(
    activeWave &&
      activeWave.status === 'ACTIVE' &&
      startedYet &&
      nowMs <= activeWave.endsAtMs + graceMs
  );

  if (hunterVisibilityMode === 'SECTOR_PING_ONLY') {
    return {
      mode: 'SECTOR_PING_ONLY',
      waveActive: waveLive,
      waveNumber: waveLive ? activeWave!.waveNumber : null,
      waveEndsAtMs: waveLive ? activeWave!.endsAtMs : null,
    };
  }

  if (hunterVisibilityMode === 'WAVE_ONLY_LIVE') {
    if (!waveLive) {
      return {
        mode: 'HIDDEN_DARK',
        waveActive: false,
        waveNumber: null,
        waveEndsAtMs: null,
      };
    }
    return {
      mode: 'LIVE_TARGET_WAVE',
      waveActive: true,
      waveNumber: activeWave!.waveNumber,
      waveEndsAtMs: activeWave!.endsAtMs,
    };
  }

  return {
    mode: 'LIVE_TARGET',
    waveActive: waveLive,
    waveNumber: waveLive ? activeWave!.waveNumber : null,
    waveEndsAtMs: waveLive ? activeWave!.endsAtMs : null,
  };
}

/**
 * 25s module-level TTL cached GPS settings (invalidated immediately on Admin save).
 * Note: Warm serverless instances may lag up to 25s on rare config edits.
 */
export async function getOrInitGpsSettings(): Promise<GpsSettingsDoc> {
  return getOrLoadCached(CACHE_KEYS.GPS_SETTINGS, TTL_CONFIG_MS, async () => {
    const ref = getAdminDb().collection('gps_settings').doc(GPS_SETTINGS_DOC_ID);
    const snap = await ref.get();
    if (snap.exists) {
      return { ...DEFAULT_GPS_SETTINGS, ...(snap.data() as Partial<GpsSettingsDoc>) } as GpsSettingsDoc;
    }
    const initial: GpsSettingsDoc = {
      ...DEFAULT_GPS_SETTINGS,
      updatedAtMs: Date.now(),
    };
    await ref.set(initial);
    await gameStateRef().set({ gpsPublicConfig: buildGpsPublicConfig(initial) }, { merge: true });
    invalidateCache(CACHE_KEYS.GAME_STATE);
    return initial;
  });
}

/**
 * 25s module-level TTL cached `geo_zones` (invalidated on zone POST/PATCH/DELETE).
 */
export async function getAllGeoZones(): Promise<GeoZoneDoc[]> {
  return getOrLoadCached(CACHE_KEYS.GEO_ZONES, TTL_CONFIG_MS, async () => {
    const snap = await getAdminDb().collection('geo_zones').get();
    return snap.docs.map((d) => d.data() as GeoZoneDoc);
  });
}

export function invalidateGpsConfigCaches(): void {
  invalidateCache(CACHE_KEYS.GPS_SETTINGS);
  invalidateCache(CACHE_KEYS.GEO_ZONES);
  invalidateCache(CACHE_KEYS.GAME_STATE);
}

/**
 * Pure helper computing whether a player hit should restrict, warn, or auto-release.
 * Unit-tested across LOCK_UNTIL_RELEASE, ELIMINATE_AND_BRIDGE, and AUTO_ON_SAFE_RETURN.
 */
export function resolveRedZoneTransition(input: {
  currentRestricted: boolean;
  consecutiveRedZoneHits: number;
  consecutiveSafeHits: number;
  firstEnteredRedZoneAtMs: number | null;
  evalResult: ZoneEvaluationResult;
  hitsRequired: number;
  graceSeconds: number;
  globalEnforcementMode: GpsSettingsDoc['redZoneEnforcementMode'];
  releaseMode: GpsSettingsDoc['restrictionReleaseMode'];
  nowMs: number;
}): {
  action: 'NONE' | 'WARN_HIT' | 'RESTRICT_LOCK' | 'ELIMINATE' | 'AUTO_RELEASE';
  nextRedHits: number;
  nextSafeHits: number;
  nextFirstEnteredAtMs: number | null;
  primaryViolation: ZoneEvaluationResult['violatedZones'][0] | null;
} {
  const {
    currentRestricted,
    consecutiveRedZoneHits,
    consecutiveSafeHits,
    firstEnteredRedZoneAtMs,
    evalResult,
    hitsRequired,
    graceSeconds,
    globalEnforcementMode,
    releaseMode,
    nowMs,
  } = input;

  if (!evalResult.accuracyAccepted) {
    return {
      action: 'NONE',
      nextRedHits: consecutiveRedZoneHits,
      nextSafeHits: 0,
      nextFirstEnteredAtMs: firstEnteredRedZoneAtMs,
      primaryViolation: null,
    };
  }

  if (evalResult.violatedZones.length > 0) {
    const primary = evalResult.violatedZones[0];
    const nextRed = consecutiveRedZoneHits + 1;
    const firstAt = firstEnteredRedZoneAtMs ?? nowMs;
    const effectiveMode =
      primary.enforcementOverride === 'WARN_ONLY'
        ? 'WARN_ONLY'
        : primary.enforcementOverride === 'LOCK_UNTIL_RELEASE'
          ? 'LOCK_UNTIL_RELEASE'
          : primary.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
            ? 'ELIMINATE_AND_BRIDGE'
            : globalEnforcementMode;

    if (effectiveMode === 'WARN_ONLY') {
      return {
        action: 'WARN_HIT',
        nextRedHits: nextRed,
        nextSafeHits: 0,
        nextFirstEnteredAtMs: firstAt,
        primaryViolation: primary,
      };
    }

    const graceExceeded = graceSeconds <= 0 || nowMs - firstAt >= graceSeconds * 1000;
    const shouldEnforce = nextRed >= hitsRequired || (graceExceeded && nextRed >= 1);

    if (!shouldEnforce) {
      return {
        action: 'WARN_HIT',
        nextRedHits: nextRed,
        nextSafeHits: 0,
        nextFirstEnteredAtMs: firstAt,
        primaryViolation: primary,
      };
    }

    if (currentRestricted && effectiveMode === 'LOCK_UNTIL_RELEASE') {
      return {
        action: 'NONE',
        nextRedHits: nextRed,
        nextSafeHits: 0,
        nextFirstEnteredAtMs: firstAt,
        primaryViolation: primary,
      };
    }

    return {
      action: effectiveMode === 'ELIMINATE_AND_BRIDGE' ? 'ELIMINATE' : 'RESTRICT_LOCK',
      nextRedHits: nextRed,
      nextSafeHits: 0,
      nextFirstEnteredAtMs: firstAt,
      primaryViolation: primary,
    };
  }

  // Strictly outside all Red Zones (and accurate fix)
  const nextSafe = consecutiveSafeHits + 1;
  if (
    currentRestricted &&
    releaseMode === 'AUTO_ON_SAFE_RETURN' &&
    evalResult.safelyClearForAutoRelease &&
    nextSafe >= 2
  ) {
    return {
      action: 'AUTO_RELEASE',
      nextRedHits: 0,
      nextSafeHits: nextSafe,
      nextFirstEnteredAtMs: null,
      primaryViolation: null,
    };
  }

  return {
    action: 'NONE',
    nextRedHits: 0,
    nextSafeHits: evalResult.safelyClearForAutoRelease ? nextSafe : 0,
    nextFirstEnteredAtMs: null,
    primaryViolation: null,
  };
}

/**
 * Atomically locks a player (`isRestricted = true`, keeps `status = 'ALIVE'` inside loop)
 * and sets `hunterViewTargetHold = true` on their hunter's `players_private`.
 */
export async function applyRedZoneLock(input: {
  playerId: string;
  restriction: PlayerRestrictionInfo;
  actorRole: 'SYSTEM' | 'ADMIN';
  actorId: string;
  actorLabel: string;
  nowMs?: number;
}): Promise<void> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();
  const gs = await getOrInitGameState();

  const txInfo = await db.runTransaction(async (tx) => {
    const pRef = db.collection('players_admin').doc(input.playerId);
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) return null;
    const player = pSnap.data() as PlayerAdminDoc;
    if (player.status !== 'ALIVE') return null;

    const nextCount = (player.restrictionCount ?? 0) + (player.isRestricted ? 0 : 1);
    const updated: PlayerAdminDoc = {
      ...player,
      isRestricted: true,
      restriction: input.restriction,
      restrictionCount: nextCount,
      updatedAtMs: nowMs,
    };
    tx.set(pRef, updated);

    if (player.uid) {
      let targetDoc: PlayerAdminDoc | null = null;
      if (player.targetId) {
        const tSnap = await tx.get(db.collection('players_admin').doc(player.targetId));
        if (tSnap.exists) targetDoc = tSnap.data() as PlayerAdminDoc;
      }
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updated,
          target: targetDoc,
          hunterNameForReveal: null,
          sectorMap,
          gameState: gs,
          nowMs,
        }),
        player.uid
      );
    }

    // Notify hunter strictly with generic hold flag — zero zone/GPS leak
    if (player.hunterId) {
      const hSnap = await tx.get(db.collection('players_admin').doc(player.hunterId));
      if (hSnap.exists) {
        const hunter = hSnap.data() as PlayerAdminDoc;
        if (hunter.uid && hunter.status === 'ALIVE') {
          tx.set(
            db.collection('players_private').doc(hunter.uid),
            { hunterViewTargetHold: true, updatedAtMs: nowMs },
            { merge: true }
          );
        }
      }
    }

    return {
      displayName: player.displayName,
      restrictionCount: nextCount,
    };
  });

  if (!txInfo) return;

  await writeAuditLog({
    action: 'RED_ZONE_RESTRICTED',
    actorRole: input.actorRole,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: input.playerId,
    metadata: {
      zoneId: input.restriction.zoneId,
      zoneName: input.restriction.zoneName,
      triggerSource: input.restriction.triggerSource,
      accuracyMeters: input.restriction.accuracyMeters,
      restrictionCount: txInfo.restrictionCount,
    },
  });

  if (txInfo.restrictionCount >= 2) {
    await recordAnomalyAlert({
      type: 'RED_ZONE_REPEAT_OFFENDER',
      severity: 'HIGH',
      summary: `${txInfo.displayName} triggered Red Zone restriction ${txInfo.restrictionCount} times.`,
      playerIds: [input.playerId],
      playerNames: [txInfo.displayName],
      metadata: {
        restrictionCount: txInfo.restrictionCount,
        zoneName: input.restriction.zoneName,
      },
    });
  }
}

/**
 * Atomically releases a `LOCK_UNTIL_RELEASE` player back into active play.
 */
export async function releaseRedZoneLock(input: {
  playerId: string;
  actorRole: 'SYSTEM' | 'MARSHAL' | 'ADMIN';
  actorId: string;
  actorLabel: string;
  note?: string;
  nowMs?: number;
}): Promise<{ ok: boolean; displayName?: string }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();
  const gs = await getOrInitGameState();

  const result = await db.runTransaction(async (tx) => {
    const pRef = db.collection('players_admin').doc(input.playerId);
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) return null;
    const player = pSnap.data() as PlayerAdminDoc;

    const updated: PlayerAdminDoc = {
      ...player,
      isRestricted: false,
      restriction: null,
      updatedAtMs: nowMs,
    };
    tx.set(pRef, updated);

    if (player.uid) {
      let targetDoc: PlayerAdminDoc | null = null;
      if (player.targetId) {
        const tSnap = await tx.get(db.collection('players_admin').doc(player.targetId));
        if (tSnap.exists) targetDoc = tSnap.data() as PlayerAdminDoc;
      }
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updated,
          target: targetDoc,
          hunterNameForReveal: null,
          sectorMap,
          gameState: gs,
          nowMs,
        }),
        player.uid
      );
    }

    if (player.hunterId) {
      const hSnap = await tx.get(db.collection('players_admin').doc(player.hunterId));
      if (hSnap.exists) {
        const hunter = hSnap.data() as PlayerAdminDoc;
        if (hunter.uid && hunter.status === 'ALIVE') {
          tx.set(
            db.collection('players_private').doc(hunter.uid),
            { hunterViewTargetHold: false, updatedAtMs: nowMs },
            { merge: true }
          );
        }
      }
    }

    return { displayName: player.displayName };
  });

  if (!result) return { ok: false };

  await writeAuditLog({
    action: 'RED_ZONE_RELEASED',
    actorRole: input.actorRole,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: input.playerId,
    metadata: { note: input.note ?? null },
  });

  return { ok: true, displayName: result.displayName };
}

/**
 * Eliminates a player for a Red Zone violation via existing `planPlayerRemovalBridge`
 * (`0` tag points, clean loop splice, handles `FINALE_1V1` winner transition).
 */
export async function eliminateForRedZone(input: {
  playerId: string;
  zoneName: string;
  triggerSource: 'LIVE_PING' | 'WAVE_REVEAL' | 'ADMIN_MANUAL';
  actorRole: 'SYSTEM' | 'ADMIN';
  actorId: string;
  actorLabel: string;
  nowMs?: number;
}): Promise<{ ok: boolean; displayName?: string; gameEnded?: boolean }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();

  const res = await db.runTransaction(async (tx) => {
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    if (!gsSnap.exists) return null;
    const gs = gsSnap.data() as GameStatePublic;

    const targetRef = db.collection('players_admin').doc(input.playerId);
    const tSnap = await tx.get(targetRef);
    if (!tSnap.exists) return null;
    const target = tSnap.data() as PlayerAdminDoc;
    if (target.status !== 'ALIVE') return null;

    const allSnap = await tx.get(db.collection('players_admin'));
    const allPlayers = allSnap.docs.map((d) => d.data() as PlayerAdminDoc);
    const aliveCount = allPlayers.filter((p) => p.status === 'ALIVE').length;
    const bridge = planPlayerRemovalBridge(target, aliveCount, gs.phase);

    let prevDoc: PlayerAdminDoc | null = null;
    let nextDoc: PlayerAdminDoc | null = null;
    if (bridge.prevId) {
      const ps = await tx.get(db.collection('players_admin').doc(bridge.prevId));
      if (ps.exists) prevDoc = ps.data() as PlayerAdminDoc;
    }
    if (bridge.nextId && bridge.nextId !== bridge.prevId) {
      const ns = await tx.get(db.collection('players_admin').doc(bridge.nextId));
      if (ns.exists) nextDoc = ns.data() as PlayerAdminDoc;
    }

    const updatedTarget: PlayerAdminDoc = {
      ...target,
      status: 'DISQUALIFIED',
      isRestricted: false,
      restriction: null,
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      eliminatedAtMs: nowMs,
      eliminatedByName: `Eliminated — Red Zone (${input.zoneName})`,
      eliminationMethod: 'RED_ZONE_ELIMINATION',
      updatedAtMs: nowMs,
    };
    tx.set(targetRef, updatedTarget);

    let updatedPrev: PlayerAdminDoc | null = null;
    let updatedNext: PlayerAdminDoc | null = null;
    if (prevDoc) {
      updatedPrev = {
        ...prevDoc,
        targetId: bridge.prevNewTargetId,
        hunterId: bridge.gameEnded ? null : prevDoc.hunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedPrev.playerId), updatedPrev);
    }
    if (nextDoc) {
      updatedNext = {
        ...nextDoc,
        hunterId: bridge.nextNewHunterId,
        updatedAtMs: nowMs,
      };
      tx.set(db.collection('players_admin').doc(updatedNext.playerId), updatedNext);
    }

    const nextAll = allPlayers.map((p) => {
      if (p.playerId === updatedTarget.playerId) return updatedTarget;
      if (updatedPrev && p.playerId === updatedPrev.playerId) return updatedPrev;
      if (updatedNext && p.playerId === updatedNext.playerId) return updatedNext;
      return p;
    });
    const winners = computeWinners(nextAll);
    const leaderboard = buildLeaderboard(nextAll, gs.showLeaderboardNames, 10);
    const gsPatch: Partial<GameStatePublic> = {
      aliveCount: bridge.newAliveCount,
      phase: bridge.newPhase,
      leaderboard,
      topHunterPlayerIds: winners.topHunterPlayerIds,
      topHunterDisplayNames: winners.topHunterDisplayNames,
      topHunterTags: winners.topHunterTags,
      ...(bridge.gameEnded
        ? {
            gameEndedAtMs: nowMs,
            phaseStartedAtMs: nowMs,
            phaseEndsAtMs: null,
            winnerPlayerId: winners.winnerPlayerId,
            winnerDisplayName: winners.winnerDisplayName,
          }
        : {}),
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    };
    tx.set(gsRef, gsPatch, { merge: true });

    const merged = { ...gs, ...gsPatch } as GameStatePublic;
    if (updatedTarget.uid) {
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedTarget,
          target: null,
          hunterNameForReveal: null,
          sectorMap,
          gameState: merged,
          nowMs,
        }),
        updatedTarget.uid
      );
    }
    if (updatedPrev?.uid) {
      const nextT =
        updatedPrev.targetId && updatedNext?.playerId === updatedPrev.targetId
          ? updatedNext
          : null;
      writePrivatePlayerInTx(
        tx,
        composePlayerPrivateDoc({
          player: updatedPrev,
          target: nextT,
          hunterNameForReveal: null,
          sectorMap,
          gameState: merged,
          nowMs,
        }),
        updatedPrev.uid
      );
    }

    return {
      displayName: target.displayName,
      attributionMode: gs.attributionMode,
      gameEnded: bridge.gameEnded,
    };
  });

  if (!res) return { ok: false };

  await addPublicEvent(
    {
      type: 'DISQUALIFICATION',
      message:
        res.attributionMode === 'FULL'
          ? `${res.displayName} was eliminated for entering a restricted Red Zone.`
          : 'An operative was eliminated for a Red Zone violation.',
      attributionState: res.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'RED_ZONE_ELIMINATION',
    actorRole: input.actorRole,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: input.playerId,
    metadata: {
      zoneName: input.zoneName,
      triggerSource: input.triggerSource,
      gameEnded: res.gameEnded,
    },
  });

  return { ok: true, displayName: res.displayName, gameEnded: res.gameEnded };
}

/**
 * Triggers a frozen Point-in-Time Global Reveal snapshot AND immediately sweeps
 * all fresh player GPS fixes against active RED_ZONEs and PLAY_BOUNDARY (`1` accurate hit!).
 */
export async function triggerGlobalRevealAndSweep(input: {
  triggeredBy: 'WAVE_CLOSE' | 'ADMIN_MANUAL';
  waveNumber?: number | null;
  durationSeconds?: number;
  actorId: string;
  actorLabel: string;
  nowMs?: number;
}): Promise<ActiveRevealSummary> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const settings = await getOrInitGpsSettings();
  let gs = await getOrInitGameState();

  // Sweep expired Yellow Zone timers sequentially BEFORE freezing reveal snapshot
  // (safely guarded against PAUSED / LOBBY / HEAD_START / ENDED inside helper)
  if (TAG_ALLOWED_PHASES.has(gs.phase)) {
    const yellowRes = await sweepExpiredYellowZones({
      settings,
      triggerSource: 'WAVE_REVEAL',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      nowMs,
    });
    if (yellowRes.eliminatedCount > 0) {
      gs = await getOrInitGameState();
    }
    const { sweepExpiredLiveness } = await import('@/lib/liveness-watchdog');
    const livenessRes = await sweepExpiredLiveness({
      triggerSource: 'WAVE_REVEAL',
      settings,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      nowMs,
    });
    if (livenessRes.swept > 0) {
      gs = await getOrInitGameState();
    }
  }

  const zones = await getAllGeoZones();
  const sectorMap = await getSectorMap();
  const lockedSectorIds = new Set(
    Array.from(sectorMap.values())
      .filter((s) => s.status === 'LOCKED')
      .map((s) => s.id)
  );

  const durationSeconds = Math.max(
    5,
    Math.min(20, input.durationSeconds ?? settings.revealDurationSeconds)
  );
  const maxAgeMs = settings.maxSnapshotAgeSeconds * 1000;

  const [playersSnap, locations] = await Promise.all([
    db.collection('players_admin').get(),
    getLocationStore().getAllLiveLocations(),
  ]);

  const locById = new Map<string, PlayerLocationDoc>();
  for (const loc of locations) locById.set(loc.playerId, loc);

  const points: RevealSnapshotPoint[] = [];
  let staleExcludedCount = 0;
  let restrictedCount = 0;
  let safeZoneEliminatedCount = 0;

  const canEnforcePhase = TAG_ALLOWED_PHASES.has(gs.phase);
  const safeZonePolicy = settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY';
  const safeZoneMaxAcc = settings.safeZoneMaxAccuracyMeters ?? 25;
  const safeZoneBuffer = settings.safeZoneEdgeBufferMeters ?? 3;
  const safeZoneRevealHitsReq = settings.safeZoneRevealHitsRequired ?? 1;

  // Collect Safe Zone violators first so we handle FINALE_1V1 dual-violation atomically
  // and execute multi-player removals strictly sequentially!
  const pendingSafeZoneElims: Array<{
    player: PlayerAdminDoc;
    loc: PlayerLocationDoc;
    zoneId: string;
    zoneName: string;
  }> = [];
  const aliveTotalForDualCheck = playersSnap.docs.filter(
    (d) => (d.data() as PlayerAdminDoc).status === 'ALIVE'
  ).length;

  for (const d of playersSnap.docs) {
    const p = d.data() as PlayerAdminDoc;
    if (p.status !== 'ALIVE') continue;

    const loc = locById.get(p.playerId);
    if (!loc) {
      staleExcludedCount++;
      continue;
    }

    const isFresh = nowMs - loc.serverUpdatedAtMs <= maxAgeMs;
    if (!isFresh) {
      staleExcludedCount++;
      continue;
    }

    let isRestrictedNow = Boolean(p.isRestricted);
    const isExempt = Boolean(p.safeZoneExemptUntilMs && p.safeZoneExemptUntilMs > nowMs);

    // 1. Safe Zone instant elimination sweep (skip exempt players!)
    if (canEnforcePhase && !isExempt) {
      const szEval = evaluateSafeZoneViolations({
        point: { lat: loc.lat, lng: loc.lng },
        accuracyMeters: loc.accuracyMeters,
        zones,
        globalSafeZonePolicy: safeZonePolicy,
        safeZoneMaxAccuracyMeters: safeZoneMaxAcc,
        safeZoneEdgeBufferMeters: safeZoneBuffer,
        lockedSectorIds,
      });

      if (szEval.lowAccuracyZoneHit) {
        await recordDeduplicatedSafeZoneLowAccAlert({
          playerId: p.playerId,
          playerName: p.displayName,
          zoneId: szEval.lowAccuracyZoneHit.zoneId,
          zoneName: szEval.lowAccuracyZoneHit.zoneName,
          accuracyMeters: loc.accuracyMeters,
          nowMs,
        });
      }

      if (szEval.enforcedHits.length > 0 && safeZoneRevealHitsReq <= 1) {
        const hit = szEval.enforcedHits[0];
        if (hit.effectivePolicy === 'ELIMINATE_IMMEDIATELY') {
          pendingSafeZoneElims.push({
            player: p,
            loc,
            zoneId: hit.zoneId,
            zoneName: hit.zoneName,
          });
          continue; // Handle sequentially below
        } else if (hit.effectivePolicy === 'LOCK_UNTIL_RELEASE' && !p.isRestricted) {
          await applyRedZoneLock({
            playerId: p.playerId,
            restriction: {
              zoneId: hit.zoneId,
              zoneName: hit.zoneName,
              triggeredAtMs: nowMs,
              triggerSource: 'WAVE_REVEAL',
              accuracyMeters: loc.accuracyMeters,
              appealStatus: 'NONE',
            },
            actorRole: 'SYSTEM',
            actorId: input.actorId,
            actorLabel: input.actorLabel,
            nowMs,
          });
          isRestrictedNow = true;
          restrictedCount++;
        }
      }
    }

    // Sweep fresh accurate fixes immediately against RED_ZONEs / PLAY_BOUNDARY
    if (canEnforcePhase && loc.accuracyMeters <= settings.maxAllowedAccuracyMeters) {
      const evalRes = evaluatePlayerZones({
        point: { lat: loc.lat, lng: loc.lng },
        accuracyMeters: loc.accuracyMeters,
        zones,
        lockedSectorIds,
        maxAllowedAccuracyMeters: settings.maxAllowedAccuracyMeters,
        redZoneEdgeBufferMeters: settings.redZoneEdgeBufferMeters,
      });

      if (evalRes.violatedZones.length > 0) {
        const primary = evalRes.violatedZones[0];
        const effectiveMode =
          primary.enforcementOverride === 'WARN_ONLY'
            ? 'WARN_ONLY'
            : primary.enforcementOverride === 'LOCK_UNTIL_RELEASE'
              ? 'LOCK_UNTIL_RELEASE'
              : primary.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
                ? 'ELIMINATE_AND_BRIDGE'
                : settings.redZoneEnforcementMode;

        if (effectiveMode === 'ELIMINATE_AND_BRIDGE') {
          await eliminateForRedZone({
            playerId: p.playerId,
            zoneName: primary.zoneName,
            triggerSource: 'WAVE_REVEAL',
            actorRole: 'SYSTEM',
            actorId: input.actorId,
            actorLabel: input.actorLabel,
            nowMs,
          });
          isRestrictedNow = true;
          restrictedCount++;
        } else if (effectiveMode === 'LOCK_UNTIL_RELEASE') {
          if (!p.isRestricted) {
            await applyRedZoneLock({
              playerId: p.playerId,
              restriction: {
                zoneId: primary.zoneId,
                zoneName: primary.zoneName,
                triggeredAtMs: nowMs,
                triggerSource: 'WAVE_REVEAL',
                accuracyMeters: loc.accuracyMeters,
                nearestSafeBearingDeg: primary.nearestExit.bearingDeg,
                nearestSafeDistanceMeters: primary.nearestExit.distanceMeters,
                appealStatus: 'NONE',
              },
              actorRole: 'SYSTEM',
              actorId: input.actorId,
              actorLabel: input.actorLabel,
              nowMs,
            });
          }
          isRestrictedNow = true;
          restrictedCount++;
        }
      } else if (p.isRestricted) {
        restrictedCount++;
      }
    } else if (p.isRestricted) {
      restrictedCount++;
    }

    points.push({
      playerId: p.playerId,
      publicCode: p.publicCode || `BLK-${String(p.badgeNumber).padStart(3, '0')}`,
      lat: loc.lat,
      lng: loc.lng,
      accuracyMeters: loc.accuracyMeters,
      isRestricted: isRestrictedNow,
      isFresh: true,
      ephemId: crypto.randomBytes(6).toString('hex'),
    });
  }

  // Process Safe Zone eliminations STRICTLY SEQUENTIALLY (never Promise.all!)
  if (aliveTotalForDualCheck === 2 && pendingSafeZoneElims.length === 2) {
    await handleDualFinalistZoneViolation({
      finalists: pendingSafeZoneElims.map((x) => ({
        playerId: x.player.playerId,
        displayName: x.player.displayName,
        zoneName: x.zoneName,
      })),
      mode: settings.dualFinalistViolationMode ?? 'ADMIN_REVIEW',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      nowMs,
    });
    safeZoneEliminatedCount =
      (settings.dualFinalistViolationMode ?? 'ADMIN_REVIEW') === 'TIEBREAKER' ? 1 : 0;
  } else {
    for (const v of pendingSafeZoneElims) {
      const done = await eliminateForSafeZone({
        playerId: v.player.playerId,
        zoneId: v.zoneId,
        zoneName: v.zoneName,
        lat: v.loc.lat,
        lng: v.loc.lng,
        accuracyMeters: v.loc.accuracyMeters,
        triggerSource: 'WAVE_REVEAL',
        actorRole: 'SYSTEM',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        nowMs,
      });
      if (done.ok) safeZoneEliminatedCount++;
    }
  }

  const revealRef = db.collection('reveal_snapshots').doc();
  const startsAtMs = nowMs;
  const expiresAtMs = nowMs + durationSeconds * 1000;

  const snapshot: RevealSnapshotDoc = {
    revealId: revealRef.id,
    triggeredBy: input.triggeredBy,
    waveNumber: input.waveNumber ?? null,
    startsAtMs,
    expiresAtMs,
    durationSeconds,
    identityMode: settings.revealIdentityMode,
    restrictedCount,
    safeZoneEliminatedCount,
    staleExcludedCount,
    totalIncludedCount: points.length,
    points,
  };

  await revealRef.set(snapshot);

  const summary: ActiveRevealSummary = {
    revealId: revealRef.id,
    startsAtMs,
    expiresAtMs,
    durationSeconds,
    restrictedCount,
    safeZoneEliminatedCount,
    identityMode: settings.revealIdentityMode,
    triggeredBy: input.triggeredBy,
    waveNumber: input.waveNumber ?? null,
  };

  await gameStateRef().set(
    {
      activeReveal: summary,
      serverTimeMs: nowMs,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );

  await addPublicEvent(
    {
      type: 'WAVE_END',
      waveNumber: input.waveNumber ?? null,
      message: `GLOBAL RADAR SWEEP ACTIVE (${durationSeconds}s) — ${points.length} signals detected${restrictedCount > 0 ? `, ${restrictedCount} restricted in Red Zones` : ''}.`,
      attributionState: gs.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'WAVE_REVEAL_TRIGGERED',
    actorRole: input.triggeredBy === 'ADMIN_MANUAL' ? 'ADMIN' : 'SYSTEM',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    metadata: {
      revealId: revealRef.id,
      durationSeconds,
      identityMode: settings.revealIdentityMode,
      includedCount: points.length,
      staleExcludedCount,
      restrictedCount,
    },
  });

  return summary;
}

/**
 * Pure serializer for `/api/play/reveal` and `/api/display/reveal`.
 * Guarantees ZERO `playerId` leaks, NEVER flags `isHunter`, enforces expiry `410 GONE`.
 */
export function serializeRevealSnapshotForViewer(input: {
  snapshot: RevealSnapshotDoc;
  viewer: 'PLAYER' | 'DISPLAY';
  callerPlayerId?: string;
  callerTargetId?: string | null;
  callerRestricted?: boolean;
  nowMs?: number;
}):
  | { ok: false; status: 410; error: string }
  | {
      ok: true;
      revealId: string;
      startsAtMs: number;
      expiresAtMs: number;
      remainingMs: number;
      durationSeconds: number;
      identityMode: RevealSnapshotDoc['identityMode'];
      restrictedCount: number;
      safeZoneEliminatedCount: number;
      points: Array<{
        ephemId: string;
        lat: number;
        lng: number;
        accuracyMeters: number;
        isRestricted: boolean;
        isSelf: boolean;
        isTarget: boolean;
        publicCode?: string;
      }>;
    } {
  const nowMs = input.nowMs ?? Date.now();
  if (nowMs > input.snapshot.expiresAtMs + REVEAL_EXPIRY_GRACE_MS) {
    return {
      ok: false,
      status: 410,
      error: 'Radar reveal window has expired.',
    };
  }

  const mode = input.snapshot.identityMode;
  const allowTargetHighlight =
    input.viewer === 'PLAYER' &&
    mode === 'TARGET_HIGHLIGHTED' &&
    !input.callerRestricted &&
    Boolean(input.callerTargetId);
  const allowNames = mode === 'NAMED_BLIPS';

  const sanitizedPoints = input.snapshot.points.map((pt) => {
    const isSelf = input.viewer === 'PLAYER' && pt.playerId === input.callerPlayerId;
    const isTarget = allowTargetHighlight && pt.playerId === input.callerTargetId;
    const out: {
      ephemId: string;
      lat: number;
      lng: number;
      accuracyMeters: number;
      isRestricted: boolean;
      isSelf: boolean;
      isTarget: boolean;
      publicCode?: string;
    } = {
      ephemId: pt.ephemId,
      lat: pt.lat,
      lng: pt.lng,
      accuracyMeters: pt.accuracyMeters,
      isRestricted: pt.isRestricted,
      isSelf,
      isTarget,
    };
    if (allowNames && pt.publicCode) {
      out.publicCode = pt.publicCode;
    }
    return out;
  });

  return {
    ok: true,
    revealId: input.snapshot.revealId,
    startsAtMs: input.snapshot.startsAtMs,
    expiresAtMs: input.snapshot.expiresAtMs,
    remainingMs: Math.max(0, input.snapshot.expiresAtMs - nowMs),
    durationSeconds: input.snapshot.durationSeconds,
    identityMode: mode,
    restrictedCount: input.snapshot.restrictedCount,
    safeZoneEliminatedCount: input.snapshot.safeZoneEliminatedCount ?? 0,
    points: sanitizedPoints,
  };
}

/**
 * Computes estimated Firestore writes for the Fest day so admins see Spark vs Blaze usage live.
 */
export function estimateFestDayGpsWrites(input: {
  playerCount: number;
  hours: number;
  preset: GpsSettingsDoc['trackingPreset'];
}): { writesPerPlayer: number; totalWrites: number; exceedsSparkFreeTier: boolean } {
  const cfg = GPS_PRESET_CONFIG[input.preset] ?? GPS_PRESET_CONFIG.SPARK_SAVER_60S;
  const writesPerPlayer = Math.ceil((input.hours * 3600) / cfg.uploadIntervalSec);
  const totalWrites = input.playerCount * writesPerPlayer;
  return {
    writesPerPlayer,
    totalWrites,
    exceedsSparkFreeTier: totalWrites > 18_000, // Leave headroom under 20k/day Spark limit
  };
}

/**
 * Helper to block restricted players inside `/api/play/tag` and `/api/play/checkpoint`.
 */
export function evaluateTeleportAndSaveAnomaly(
  prev: PlayerLocationDoc | null,
  next: PlayerLocationDoc,
  playerName: string,
  thresholdMps: number
): Promise<string | null> {
  const check = evaluateTeleportSpoof({ prev, next, thresholdMps });
  if (!check.suspicious) return Promise.resolve(null);
  return recordAnomalyAlert({
    type: 'GPS_SPOOF_OR_TELEPORT',
    severity: 'HIGH',
    summary: `${playerName} GPS jump detected: ${check.reason}`,
    playerIds: [next.playerId],
    playerNames: [playerName],
    metadata: {
      impliedSpeedMps: check.impliedSpeedMps,
      distanceMeters: check.distanceMeters,
      accuracyMeters: next.accuracyMeters,
    },
  });
}
