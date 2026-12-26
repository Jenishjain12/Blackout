// ==============================================================================
// BLACKOUT // UNIFIED 5-MINUTE LIVENESS, GPS-OFF & OFFLINE WATCHDOG
// Server-authoritative, quota-safe (zero extra healthy-ping players_admin writes),
// strictly sequential loop-bridge transactions, anti-toggle flap protection.
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import { DEFAULT_GPS_SETTINGS, TAG_ALLOWED_PHASES } from '@/lib/constants';
import {
  buildLeaderboard,
  computeWinners,
  planPlayerRemovalBridge,
} from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import { handleDualFinalistZoneViolation } from '@/lib/safe-zone-service';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import {
  addPublicEvent,
  composePlayerPrivateDoc,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type {
  GamePhase,
  GameStatePublic,
  GpsSettingsDoc,
  LivenessDisplayStatus,
  LivenessGpsHealth,
  LivenessStateMirror,
  LivenessTimeoutReason,
  PlayerAdminDoc,
  PlayerLocationDoc,
} from '@/types/game';

export interface LivenessClassification {
  displayStatus: LivenessDisplayStatus;
  mirrorState: LivenessStateMirror;
  activeCountdownType: LivenessTimeoutReason | null;
  expiresAtMs: number | null;
  remainingSeconds: number | null;
  secondsSinceSeen: number;
  isExpired: boolean;
}

export function resolveEffectiveStaleAfterSeconds(
  settings: Partial<GpsSettingsDoc>
): number {
  const base = settings.staleWarningAfterSeconds ?? DEFAULT_GPS_SETTINGS.staleWarningAfterSeconds;
  if (settings.trackingPreset === 'FINALE_8S') {
    return Math.min(base, 25);
  }
  if (settings.trackingPreset === 'BALANCED_20S') {
    return Math.min(base, 45);
  }
  return base;
}

export function isLivenessTimeoutMethod(
  method: string | null | undefined
): method is LivenessTimeoutReason {
  return (
    method === 'GPS_OFF_TIMEOUT' ||
    method === 'OFFLINE_TIMEOUT' ||
    method === 'APP_CLOSED_TIMEOUT'
  );
}

/**
 * Pure, deterministic liveness classifier used by:
 *  - `GET /api/admin/locations`
 *  - `GET /api/admin/liveness`
 *  - `sweepExpiredLiveness()`
 *  - `POST /api/play/location` & `POST /api/play/heartbeat` late-reconnect guard
 *  - `tests/liveness-watchdog.test.ts`
 *
 * INVARIANT: If both GPS_OFF and OFFLINE/APP_CLOSED timers are ticking,
 * the EARLIEST expiring timestamp wins so turning off internet cannot reset
 * or extend an already-ticking GPS-off countdown.
 */
export function classifyPlayerLiveness(input: {
  loc: Partial<PlayerLocationDoc> | null | undefined;
  player: Pick<
    PlayerAdminDoc,
    | 'playerId'
    | 'status'
    | 'eliminationMethod'
    | 'livenessExemptUntilMs'
    | 'checkedInAtMs'
    | 'updatedAtMs'
  >;
  settings: Partial<GpsSettingsDoc>;
  phase: GamePhase;
  serverNow: number;
}): LivenessClassification {
  const { loc, player, settings, phase, serverNow } = input;

  const lastSeenAtMs =
    loc?.lastSeenAtMs ??
    loc?.serverUpdatedAtMs ??
    player.checkedInAtMs ??
    player.updatedAtMs ??
    serverNow;
  const secondsSinceSeen = Math.max(0, Math.floor((serverNow - lastSeenAtMs) / 1000));

  if (player.status !== 'ALIVE') {
    if (isLivenessTimeoutMethod(player.eliminationMethod)) {
      return {
        displayStatus: 'ELIMINATED_TIMEOUT',
        mirrorState: 'OFFLINE',
        activeCountdownType: player.eliminationMethod,
        expiresAtMs: null,
        remainingSeconds: 0,
        secondsSinceSeen,
        isExpired: false,
      };
    }
    return {
      displayStatus: 'ONLINE_ACTIVE',
      mirrorState: 'ONLINE_ACTIVE',
      activeCountdownType: null,
      expiresAtMs: null,
      remainingSeconds: null,
      secondsSinceSeen,
      isExpired: false,
    };
  }

  if (player.livenessExemptUntilMs && player.livenessExemptUntilMs > serverNow) {
    return {
      displayStatus: 'LIVENESS_EXEMPT',
      mirrorState: 'EXEMPT',
      activeCountdownType: null,
      expiresAtMs: null,
      remainingSeconds: Math.max(0, Math.ceil((player.livenessExemptUntilMs - serverNow) / 1000)),
      secondsSinceSeen,
      isExpired: false,
    };
  }

  const enabled = settings.livenessWatchdogEnabled !== false;
  if (!enabled || !TAG_ALLOWED_PHASES.has(phase)) {
    return {
      displayStatus: 'ONLINE_ACTIVE',
      mirrorState: 'ONLINE_ACTIVE',
      activeCountdownType: null,
      expiresAtMs: null,
      remainingSeconds: null,
      secondsSinceSeen,
      isExpired: false,
    };
  }

  const gpsOffTimeoutMs =
    Math.max(30, settings.gpsOffTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.gpsOffTimeoutSeconds) * 1000;
  const offlineTimeoutMs =
    Math.max(30, settings.offlineTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.offlineTimeoutSeconds) * 1000;
  const appClosedTimeoutMs =
    Math.max(30, settings.appClosedTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.appClosedTimeoutSeconds) * 1000;
  const staleAfterMs = resolveEffectiveStaleAfterSeconds(settings) * 1000;
  const graceMs =
    Math.max(0, settings.livenessGraceSeconds ?? DEFAULT_GPS_SETTINGS.livenessGraceSeconds) * 1000;

  const candidates: Array<{
    displayStatus: LivenessDisplayStatus;
    mirrorState: LivenessStateMirror;
    type: LivenessTimeoutReason;
    expiresAtMs: number;
  }> = [];

  // Candidate 1: GPS-Off timer (active even if phone stops sending heartbeats later!)
  const gpsHealth: LivenessGpsHealth = loc?.gpsHealth ?? 'OK';
  const hasGpsOffState =
    gpsHealth !== 'OK' || (typeof loc?.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0);
  if (hasGpsOffState) {
    const gpsOffExp =
      typeof loc?.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0
        ? loc.gpsOffExpiresAtMs
        : (loc?.gpsOffStartedAtMs ?? lastSeenAtMs) + gpsOffTimeoutMs;
    candidates.push({
      displayStatus: 'GPS_OFF_COUNTDOWN',
      mirrorState: 'GPS_OFF',
      type: 'GPS_OFF_TIMEOUT',
      expiresAtMs: gpsOffExp,
    });
  }

  // Candidate 2: Disconnect / App-Closed timer
  const msSinceSeen = Math.max(0, serverNow - lastSeenAtMs);
  if (msSinceSeen > staleAfterMs) {
    const isClosed =
      loc?.lastClientEvent === 'PAGE_HIDDEN' || loc?.lastClientEvent === 'PAGE_CLOSED';
    if (isClosed) {
      const anchor = loc?.pageHiddenAtMs ?? lastSeenAtMs;
      candidates.push({
        displayStatus: 'APP_CLOSED_COUNTDOWN',
        mirrorState: 'APP_CLOSED',
        type: 'APP_CLOSED_TIMEOUT',
        expiresAtMs: anchor + appClosedTimeoutMs,
      });
    } else {
      candidates.push({
        displayStatus: 'OFFLINE_COUNTDOWN',
        mirrorState: 'OFFLINE',
        type: 'OFFLINE_TIMEOUT',
        expiresAtMs: lastSeenAtMs + offlineTimeoutMs,
      });
    }
  }

  if (candidates.length === 0) {
    return {
      displayStatus: 'ONLINE_ACTIVE',
      mirrorState: 'ONLINE_ACTIVE',
      activeCountdownType: null,
      expiresAtMs: null,
      remainingSeconds: null,
      secondsSinceSeen,
      isExpired: false,
    };
  }

  // Earliest expiring timestamp strictly wins!
  candidates.sort((a, b) => a.expiresAtMs - b.expiresAtMs);
  const winner = candidates[0];
  const remainingSeconds = Math.max(0, Math.ceil((winner.expiresAtMs - serverNow) / 1000));
  const isExpired = serverNow >= winner.expiresAtMs + graceMs;

  return {
    displayStatus: winner.displayStatus,
    mirrorState: winner.mirrorState,
    activeCountdownType: winner.type,
    expiresAtMs: winner.expiresAtMs,
    remainingSeconds,
    secondsSinceSeen,
    isExpired,
  };
}

/**
 * Pure anti-toggle GPS-off timer planner.
 * Never extends an active timer; resumes remaining budget if player re-triggers
 * inside `reentryCooldownSeconds` (default 60s).
 */
export function planGpsOffTimer(input: {
  loc: Partial<PlayerLocationDoc> | null | undefined;
  timeoutSeconds: number;
  reentryCooldownSeconds: number;
  nowMs: number;
}): {
  gpsOffStartedAtMs: number;
  gpsOffExpiresAtMs: number;
  resumedFromFlap: boolean;
} {
  const { loc, timeoutSeconds, reentryCooldownSeconds, nowMs } = input;
  const fullMs = Math.max(30, timeoutSeconds) * 1000;

  if (typeof loc?.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0) {
    return {
      gpsOffStartedAtMs: loc.gpsOffStartedAtMs ?? nowMs,
      gpsOffExpiresAtMs: loc.gpsOffExpiresAtMs,
      resumedFromFlap: false,
    };
  }

  const cooldownMs = Math.max(0, reentryCooldownSeconds) * 1000;
  const recoveredAt = loc?.lastLivenessRecoveredAtMs ?? null;
  const savedRemaining = loc?.lastLivenessRemainingMs ?? null;
  if (
    cooldownMs > 0 &&
    recoveredAt !== null &&
    nowMs - recoveredAt < cooldownMs &&
    savedRemaining !== null &&
    savedRemaining > 0 &&
    savedRemaining < fullMs
  ) {
    return {
      gpsOffStartedAtMs: nowMs,
      gpsOffExpiresAtMs: nowMs + savedRemaining,
      resumedFromFlap: true,
    };
  }

  return {
    gpsOffStartedAtMs: nowMs,
    gpsOffExpiresAtMs: nowMs + fullMs,
    resumedFromFlap: false,
  };
}

/**
 * Pure recovery planner run ONLY when a valid `hasFix: true` GPS fix clears an
 * active `GPS_OFF` or stale `OFFLINE`/`APP_CLOSED` timer.
 */
export function planLivenessRecovery(input: {
  loc: Partial<PlayerLocationDoc> | null | undefined;
  settings: Partial<GpsSettingsDoc>;
  nowMs: number;
}): {
  wasRecovering: boolean;
  lastLivenessRecoveredAtMs: number | null;
  lastLivenessRemainingMs: number | null;
  livenessFlapCount: number;
  shouldEmitFlapAlert: boolean;
} {
  const { loc, settings, nowMs } = input;
  const prevFlaps = loc?.livenessFlapCount ?? 0;

  const staleAfterMs = resolveEffectiveStaleAfterSeconds(settings) * 1000;
  const lastSeenAtMs = loc?.lastSeenAtMs ?? loc?.serverUpdatedAtMs ?? null;
  const offlineTimeoutMs =
    Math.max(30, settings.offlineTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.offlineTimeoutSeconds) * 1000;
  const appClosedTimeoutMs =
    Math.max(30, settings.appClosedTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.appClosedTimeoutSeconds) * 1000;

  const hadGpsOff =
    (loc?.gpsHealth && loc.gpsHealth !== 'OK') ||
    (typeof loc?.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0);
  const hadDisconnect =
    lastSeenAtMs !== null && nowMs - lastSeenAtMs > staleAfterMs;

  if (!hadGpsOff && !hadDisconnect) {
    return {
      wasRecovering: false,
      lastLivenessRecoveredAtMs: loc?.lastLivenessRecoveredAtMs ?? null,
      lastLivenessRemainingMs: loc?.lastLivenessRemainingMs ?? null,
      livenessFlapCount: prevFlaps,
      shouldEmitFlapAlert: false,
    };
  }

  let earliestRemMs = Number.MAX_SAFE_INTEGER;
  if (hadGpsOff && typeof loc?.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0) {
    earliestRemMs = Math.min(earliestRemMs, Math.max(1_000, loc.gpsOffExpiresAtMs - nowMs));
  }
  if (hadDisconnect && lastSeenAtMs !== null) {
    const isClosed =
      loc?.lastClientEvent === 'PAGE_HIDDEN' || loc?.lastClientEvent === 'PAGE_CLOSED';
    const anchor = isClosed ? loc?.pageHiddenAtMs ?? lastSeenAtMs : lastSeenAtMs;
    const tMs = isClosed ? appClosedTimeoutMs : offlineTimeoutMs;
    earliestRemMs = Math.min(earliestRemMs, Math.max(1_000, anchor + tMs - nowMs));
  }

  const nextFlaps = prevFlaps + 1;
  return {
    wasRecovering: true,
    lastLivenessRecoveredAtMs: nowMs,
    lastLivenessRemainingMs:
      earliestRemMs < Number.MAX_SAFE_INTEGER ? earliestRemMs : null,
    livenessFlapCount: nextFlaps,
    shouldEmitFlapAlert: nextFlaps >= 3,
  };
}

export function getLivenessTimeoutCopy(reason: LivenessTimeoutReason): {
  title: string;
  publicAnon: string;
  eliminatedByLabel: string;
} {
  switch (reason) {
    case 'GPS_OFF_TIMEOUT':
      return {
        title: 'Location disabled beyond 5-minute limit',
        publicAnon: 'A player was eliminated after keeping Location disabled past the 5-minute limit.',
        eliminatedByLabel: 'Eliminated — Location Disabled (5m Limit)',
      };
    case 'OFFLINE_TIMEOUT':
      return {
        title: 'Internet / connection lost beyond 5-minute limit',
        publicAnon: 'A player was eliminated after staying offline past the 5-minute limit.',
        eliminatedByLabel: 'Eliminated — Connection Lost (5m Limit)',
      };
    case 'APP_CLOSED_TIMEOUT':
      return {
        title: 'App closed / device unresponsive beyond 5-minute limit',
        publicAnon: 'A player was eliminated after closing the app past the 5-minute limit.',
        eliminatedByLabel: 'Eliminated — App Closed (5m Limit)',
      };
  }
}

/**
 * Eliminates a single ALIVE player for exceeding their 5-minute liveness window.
 * Strictly atomic via `planPlayerRemovalBridge`, 0 tag points awarded,
 * preserves Hamiltonian cycle and updates `aliveCount` & `players_private`.
 */
export async function eliminateForLivenessTimeout(input: {
  playerId: string;
  reason: LivenessTimeoutReason;
  lastSeenAtMs: number | null;
  triggerSource: 'SWEEP' | 'LATE_RECONNECT' | 'WAVE_REVEAL' | 'WAVE_CLOSE' | 'ADMIN_MANUAL';
  actorRole?: 'SYSTEM' | 'ADMIN';
  actorId?: string;
  actorLabel?: string;
  nowMs?: number;
}): Promise<{ ok: boolean; displayName?: string; gameEnded?: boolean }> {
  const db = getAdminDb();
  const nowMs = input.nowMs ?? Date.now();
  const sectorMap = await getSectorMap();
  const copy = getLivenessTimeoutCopy(input.reason);

  const txOut = await db.runTransaction(async (tx) => {
    const gsRef = gameStateRef();
    const gsSnap = await tx.get(gsRef);
    if (!gsSnap.exists) return null;
    const gs = gsSnap.data() as GameStatePublic;
    if (!TAG_ALLOWED_PHASES.has(gs.phase)) return null;

    const targetRef = db.collection('players_admin').doc(input.playerId);
    const tSnap = await tx.get(targetRef);
    if (!tSnap.exists) return null;
    const target = tSnap.data() as PlayerAdminDoc;
    if (target.status !== 'ALIVE') return null;
    if (target.livenessExemptUntilMs && target.livenessExemptUntilMs > nowMs) return null;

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
      yellowZoneState: null,
      livenessState: 'OFFLINE',
      gpsOffExpiresAtMs: null,
      pendingLivenessReview: false,
      pendingLivenessReason: null,
      targetId: null,
      hunterId: null,
      isPingExposed: false,
      eliminatedAtMs: nowMs,
      eliminatedByName: copy.eliminatedByLabel,
      eliminationMethod: input.reason,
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
      aliveCount: Math.max(0, bridge.newAliveCount),
      totalEliminations: (gs.totalEliminations ?? 0) + 1,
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

    // Clear location timer fields cleanly
    tx.set(
      db.collection('player_locations').doc(input.playerId),
      {
        gpsOffStartedAtMs: null,
        gpsOffExpiresAtMs: null,
        offlineTimerFrozenRemainingMs: null,
        gpsOffTimerFrozenRemainingMs: null,
      },
      { merge: true }
    );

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
      const priv = composePlayerPrivateDoc({
        player: updatedPrev,
        target: nextT,
        hunterNameForReveal: null,
        sectorMap,
        gameState: merged,
        nowMs,
      });
      priv.hunterViewTargetHold = false;
      priv.targetEliminatedNotice = bridge.gameEnded
        ? 'Final opponent timed out (Connection/GPS) — Round concluded!'
        : 'Previous target timed out (Connection/GPS) — new contract assigned.';
      writePrivatePlayerInTx(tx, priv, updatedPrev.uid);
    }

    return {
      displayName: target.displayName,
      attributionMode: gs.attributionMode,
      gameEnded: bridge.gameEnded,
    };
  });

  if (!txOut) return { ok: false };
  invalidateCache(CACHE_KEYS.GAME_STATE);

  await addPublicEvent(
    {
      type: 'DISQUALIFICATION',
      message:
        txOut.attributionMode === 'FULL'
          ? `${txOut.displayName} eliminated — ${copy.title}.`
          : copy.publicAnon,
      attributionState: txOut.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: input.reason,
    actorRole: input.actorRole ?? 'SYSTEM',
    actorId: input.actorId ?? 'LIVENESS_WATCHDOG',
    actorLabel: input.actorLabel ?? 'Liveness Watchdog',
    subjectPlayerId: input.playerId,
    metadata: {
      reason: input.reason,
      lastSeenAtMs: input.lastSeenAtMs,
      triggerSource: input.triggerSource,
      gameEnded: txOut.gameEnded,
    },
  }).catch(() => undefined);

  return { ok: true, displayName: txOut.displayName, gameEnded: txOut.gameEnded };
}

/**
 * Quota-safe, strictly sequential sweep of all ALIVE players past their 5-min limit.
 * Loads projected `player_locations` ONLY (NO `replayTrail`, NO lat/lng coords!).
 */
export async function sweepExpiredLiveness(input?: {
  triggerSource?: 'SWEEP' | 'WAVE_REVEAL' | 'WAVE_CLOSE' | 'ADMIN_MANUAL';
  settings?: Partial<GpsSettingsDoc>;
  actorId?: string;
  actorLabel?: string;
  nowMs?: number;
}): Promise<{
  swept: number;
  flagged: number;
  skippedReason: string | null;
  eliminatedNames: string[];
}> {
  const db = getAdminDb();
  const nowMs = input?.nowMs ?? Date.now();
  const [gs, loadedSettings] = await Promise.all([
    getOrInitGameState(),
    input?.settings ? Promise.resolve(input.settings) : getOrInitGpsSettings(),
  ]);

  if (loadedSettings.livenessWatchdogEnabled === false) {
    return { swept: 0, flagged: 0, skippedReason: 'WATCHDOG_DISABLED', eliminatedNames: [] };
  }
  if (!TAG_ALLOWED_PHASES.has(gs.phase)) {
    return { swept: 0, flagged: 0, skippedReason: `PHASE_${gs.phase}`, eliminatedNames: [] };
  }

  const [aliveSnap, locDocs] = await Promise.all([
    db.collection('players_admin').where('status', '==', 'ALIVE').get(),
    getLocationStore().getAllLivenessDocs(),
  ]);

  const locById = new Map<string, Partial<PlayerLocationDoc>>();
  for (const l of locDocs) {
    if (l.playerId) locById.set(l.playerId, l);
  }

  const expired: Array<{
    player: PlayerAdminDoc;
    reason: LivenessTimeoutReason;
    lastSeenAtMs: number | null;
  }> = [];

  for (const d of aliveSnap.docs) {
    const player = d.data() as PlayerAdminDoc;
    const loc = locById.get(player.playerId) ?? null;
    const cls = classifyPlayerLiveness({
      loc,
      player,
      settings: loadedSettings,
      phase: gs.phase,
      serverNow: nowMs,
    });
    if (cls.isExpired && cls.activeCountdownType) {
      expired.push({
        player,
        reason: cls.activeCountdownType,
        lastSeenAtMs: loc?.lastSeenAtMs ?? loc?.serverUpdatedAtMs ?? null,
      });
    }
  }

  if (expired.length === 0) {
    return { swept: 0, flagged: 0, skippedReason: null, eliminatedNames: [] };
  }

  const mode = loadedSettings.livenessEnforcementMode ?? DEFAULT_GPS_SETTINGS.livenessEnforcementMode;

  if (mode === 'PREVIEW_CONFIRM') {
    const batch = db.batch();
    let flagged = 0;
    for (const item of expired) {
      if (item.player.pendingLivenessReview && item.player.pendingLivenessReason === item.reason) {
        continue;
      }
      batch.set(
        db.collection('players_admin').doc(item.player.playerId),
        {
          pendingLivenessReview: true,
          pendingLivenessReason: item.reason,
          livenessState:
            item.reason === 'GPS_OFF_TIMEOUT'
              ? 'GPS_OFF'
              : item.reason === 'APP_CLOSED_TIMEOUT'
                ? 'APP_CLOSED'
                : 'OFFLINE',
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      flagged++;
    }
    if (flagged > 0) await batch.commit();
    return { swept: 0, flagged, skippedReason: null, eliminatedNames: [] };
  }

  // Dual-finalist guard: never leave 0 winners silently!
  if (gs.phase === 'FINALE_1V1' && expired.length >= 2) {
    await handleDualFinalistZoneViolation({
      finalists: expired.slice(0, 2).map((e) => ({
        playerId: e.player.playerId,
        displayName: e.player.displayName,
        zoneName: getLivenessTimeoutCopy(e.reason).title,
      })),
      mode: loadedSettings.dualFinalistViolationMode ?? 'ADMIN_REVIEW',
      actorId: input?.actorId ?? 'LIVENESS_WATCHDOG',
      actorLabel: input?.actorLabel ?? 'Liveness Watchdog',
      nowMs,
    });
    return { swept: 0, flagged: 2, skippedReason: 'DUAL_FINALIST_GUARD', eliminatedNames: [] };
  }

  // Strictly sequential elimination — never parallel Promise.all on loop pointers!
  const eliminatedNames: string[] = [];
  for (const item of expired) {
    const res = await eliminateForLivenessTimeout({
      playerId: item.player.playerId,
      reason: item.reason,
      lastSeenAtMs: item.lastSeenAtMs,
      triggerSource: input?.triggerSource ?? 'SWEEP',
      actorId: input?.actorId,
      actorLabel: input?.actorLabel,
      nowMs,
    });
    if (res.ok && res.displayName) {
      eliminatedNames.push(res.displayName);
    }
    if (res.gameEnded) break;
  }

  return {
    swept: eliminatedNames.length,
    flagged: 0,
    skippedReason: null,
    eliminatedNames,
  };
}

/**
 * Freezes all active GPS_OFF, OFFLINE, and APP_CLOSED timers when entering PAUSED
 * (e.g., Gyanmandir Auditorium intermission).
 */
export async function freezeAllLivenessTimers(nowMs: number): Promise<number> {
  const db = getAdminDb();
  const settings = await getOrInitGpsSettings();
  const [aliveSnap, locDocs] = await Promise.all([
    db.collection('players_admin').where('status', '==', 'ALIVE').get(),
    getLocationStore().getAllLivenessDocs(),
  ]);
  const locById = new Map<string, Partial<PlayerLocationDoc>>();
  for (const l of locDocs) {
    if (l.playerId) locById.set(l.playerId, l);
  }

  const staleAfterMs = resolveEffectiveStaleAfterSeconds(settings) * 1000;
  const offlineTimeoutMs =
    Math.max(30, settings.offlineTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.offlineTimeoutSeconds) * 1000;
  const appClosedTimeoutMs =
    Math.max(30, settings.appClosedTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.appClosedTimeoutSeconds) * 1000;

  let batch = db.batch();
  let ops = 0;
  let frozen = 0;

  for (const d of aliveSnap.docs) {
    const loc = locById.get(d.id);
    if (!loc) continue;
    const patch: Partial<PlayerLocationDoc> = {};

    if (typeof loc.gpsOffExpiresAtMs === 'number' && loc.gpsOffExpiresAtMs > 0) {
      patch.gpsOffTimerFrozenRemainingMs = Math.max(1_000, loc.gpsOffExpiresAtMs - nowMs);
    }

    const lastSeen = loc.lastSeenAtMs ?? loc.serverUpdatedAtMs ?? null;
    if (lastSeen !== null && nowMs - lastSeen > staleAfterMs) {
      const isClosed =
        loc.lastClientEvent === 'PAGE_HIDDEN' || loc.lastClientEvent === 'PAGE_CLOSED';
      const anchor = isClosed ? loc.pageHiddenAtMs ?? lastSeen : lastSeen;
      const tMs = isClosed ? appClosedTimeoutMs : offlineTimeoutMs;
      patch.offlineTimerFrozenRemainingMs = Math.max(1_000, anchor + tMs - nowMs);
    }

    if (Object.keys(patch).length > 0) {
      batch.set(db.collection('player_locations').doc(d.id), patch, { merge: true });
      ops++;
      frozen++;
      if (ops >= 400) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
  }
  if (ops > 0) await batch.commit();
  return frozen;
}

/**
 * Resumes frozen liveness timers on leaving PAUSED, applying `roundResumeGraceSeconds`
 * (default 90s) so players exiting Gyanmandir Auditorium aren't falsely timed out.
 */
export async function resumeAllLivenessTimers(
  nowMs: number,
  resumeGraceSec?: number
): Promise<number> {
  const db = getAdminDb();
  const settings = await getOrInitGpsSettings();
  const graceMs =
    Math.max(0, resumeGraceSec ?? settings.roundResumeGraceSeconds ?? DEFAULT_GPS_SETTINGS.roundResumeGraceSeconds) *
    1000;
  const offlineTimeoutMs =
    Math.max(30, settings.offlineTimeoutSeconds ?? DEFAULT_GPS_SETTINGS.offlineTimeoutSeconds) * 1000;

  const [aliveSnap, locDocs] = await Promise.all([
    db.collection('players_admin').where('status', '==', 'ALIVE').get(),
    getLocationStore().getAllLivenessDocs(),
  ]);
  const locById = new Map<string, Partial<PlayerLocationDoc>>();
  for (const l of locDocs) {
    if (l.playerId) locById.set(l.playerId, l);
  }

  let batch = db.batch();
  let ops = 0;
  let resumed = 0;

  for (const d of aliveSnap.docs) {
    const loc = locById.get(d.id);
    if (!loc) continue;
    const patch: Partial<PlayerLocationDoc> = {};

    if (typeof loc.gpsOffTimerFrozenRemainingMs === 'number' && loc.gpsOffTimerFrozenRemainingMs > 0) {
      patch.gpsOffExpiresAtMs = nowMs + Math.max(loc.gpsOffTimerFrozenRemainingMs, graceMs);
      patch.gpsOffTimerFrozenRemainingMs = null;
    }

    if (typeof loc.offlineTimerFrozenRemainingMs === 'number' && loc.offlineTimerFrozenRemainingMs > 0) {
      const targetRem = Math.max(loc.offlineTimerFrozenRemainingMs, graceMs);
      // Anchor lastSeenAtMs so `lastSeenAtMs + offlineTimeoutMs === nowMs + targetRem`
      patch.lastSeenAtMs = nowMs - (offlineTimeoutMs - targetRem);
      patch.offlineTimerFrozenRemainingMs = null;
    } else {
      // Refresh online baseline cleanly for Round 2 start
      patch.lastSeenAtMs = nowMs;
    }

    batch.set(db.collection('player_locations').doc(d.id), patch, { merge: true });
    ops++;
    resumed++;
    if (ops >= 400) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
  return resumed;
}

/**
 * Helper to record `LIVENESS_REPEAT_FLAP` anomaly when a player repeatedly drops
 * and restores GPS or connection >= 3 times.
 */
export async function recordLivenessFlapAnomaly(input: {
  playerId: string;
  playerName: string;
  flapCount: number;
  nowMs?: number;
}): Promise<void> {
  await recordAnomalyAlert(
    {
      type: 'LIVENESS_REPEAT_FLAP',
      severity: 'MEDIUM',
      summary: `${input.playerName} triggered ${input.flapCount} GPS-off / disconnect recoveries (possible toggle stalling).`,
      playerIds: [input.playerId],
      playerNames: [input.playerName],
      metadata: { flapCount: input.flapCount },
    },
    input.nowMs
  ).catch(() => undefined);
}
