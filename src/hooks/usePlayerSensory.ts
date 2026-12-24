'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildFinalCountdownSchedule,
  computeCueDelayMs,
  CueDeduplicator,
  DEFAULT_SENSORY_PREFS,
  shouldFireWaveOpening,
  type SensoryPreferences,
} from '@/lib/sensory-scheduler';
import {
  loadSensoryPrefs,
  saveSensoryPrefs,
  triggerSensoryCue,
} from '@/lib/player-sensory';
import type { GameStatePublic, PlayerPrivateDoc } from '@/types/game';

interface UsePlayerSensoryOptions {
  gameState: GameStatePublic | null;
  player: PlayerPrivateDoc | null;
  clockOffsetMs: number;
  stageMode?: boolean;
}

/**
 * Synchronizes procedural Web Audio cues, haptics, and screen-edge pulses
 * with server-clock wave pre-roll, accelerating 10s countdown, and player
 * state diffs — silently baselining on initial mount to prevent refresh spam.
 */
export function usePlayerSensory({
  gameState,
  player,
  clockOffsetMs,
  stageMode = false,
}: UsePlayerSensoryOptions): {
  prefs: SensoryPreferences;
  updatePrefs: (next: SensoryPreferences) => void;
  preRollRemainingMs: number;
} {
  const [prefs, setPrefs] = useState<SensoryPreferences>(DEFAULT_SENSORY_PREFS);
  const [preRollRemainingMs, setPreRollRemainingMs] = useState(0);

  const prefsRef = useRef<SensoryPreferences>(prefs);
  prefsRef.current = prefs;

  const dedupRef = useRef(new CueDeduplicator());
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const baselineReadyRef = useRef(false);
  const prevStateRef = useRef<{
    phase: string | null;
    tagsCount: number;
    targetCode: string | null;
    isRestricted: boolean;
    warningId: string | null;
    status: string | null;
    yellowActive: boolean;
  }>({
    phase: null,
    tagsCount: 0,
    targetCode: null,
    isRestricted: false,
    warningId: null,
    status: null,
    yellowActive: false,
  });

  useEffect(() => {
    if (stageMode) {
      // Stage mode (/display) ALWAYS starts strictly MUTED until operator tap!
      setPrefs({
        mode: 'OFF',
        volumeProfile: 'NORMAL_75',
        visualPulseEnabled: true,
        countdownTicksEnabled: true,
      });
      return;
    }
    const loaded = loadSensoryPrefs();
    setPrefs(loaded);
  }, [stageMode]);

  const clearScheduled = useCallback(() => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
  }, []);

  const updatePrefs = useCallback(
    (next: SensoryPreferences) => {
      setPrefs(next);
      prefsRef.current = next;
      if (next.mode === 'OFF') {
        clearScheduled();
      }
      if (!stageMode) {
        saveSensoryPrefs(next);
      }
    },
    [clearScheduled, stageMode]
  );

  // Clean up on unmount
  useEffect(() => clearScheduled, [clearScheduled]);

  // Smooth pre-roll display countdown (`WAVE #X IN 02.4s`)
  useEffect(() => {
    const w = gameState?.activeWave;
    if (!w || w.status !== 'ACTIVE' || gameState?.phase === 'PAUSED') {
      setPreRollRemainingMs(0);
      return;
    }
    const check = () => {
      const syncedNow = Date.now() + clockOffsetMs;
      const rem = w.startedAtMs - syncedNow;
      setPreRollRemainingMs(rem > 0 ? rem : 0);
    };
    check();
    const id = setInterval(check, 100);
    return () => clearInterval(id);
  }, [gameState?.activeWave, gameState?.phase, clockOffsetMs]);

  // Schedule Wave Pre-Roll, Opening Horn, 10s Accelerating Ticks & Signal Dark Drop
  useEffect(() => {
    clearScheduled();
    const w = gameState?.activeWave;
    if (!w || w.status !== 'ACTIVE' || gameState?.phase === 'PAUSED' || gameState?.phase === 'ENDED') {
      return;
    }

    const syncedNow = Date.now() + clockOffsetMs;
    const dedup = dedupRef.current;
    const opening = shouldFireWaveOpening({
      targetStartMs: w.startedAtMs,
      serverNowMs: syncedNow,
    });

    if (opening === 'SCHEDULE_PREROLL_AND_START') {
      const startDelayMs = computeCueDelayMs(w.startedAtMs, clockOffsetMs);
      // Pre-roll sonar pings at T-3s, T-2s, T-1s
      for (const sec of [3, 2, 1]) {
        const preTarget = w.startedAtMs - sec * 1000;
        if (preTarget > syncedNow - 50) {
          const d = Math.max(0, preTarget - syncedNow);
          const key = `wave:${w.waveNumber}:preroll:${sec}`;
          timersRef.current.push(
            setTimeout(() => {
              if (dedup.claim(key)) {
                triggerSensoryCue('WAVE_PREROLL', prefsRef.current, { stageMode });
              }
            }, d)
          );
        }
      }
      // Opening wave horn exactly at startsAt
      const startKey = `wave:${w.waveNumber}:start`;
      timersRef.current.push(
        setTimeout(() => {
          if (dedup.claim(startKey)) {
            triggerSensoryCue('WAVE_START', prefsRef.current, { stageMode });
          }
        }, startDelayMs)
      );
    } else if (opening === 'FIRE_NOW') {
      const startKey = `wave:${w.waveNumber}:start`;
      if (dedup.claim(startKey)) {
        triggerSensoryCue('WAVE_START', prefsRef.current, { stageMode });
      }
    } else if (opening === 'LATE_JOIN_SOFT_TICK') {
      const lateKey = `wave:${w.waveNumber}:late`;
      if (dedup.claim(lateKey)) {
        triggerSensoryCue('WAVE_LATE_JOIN', prefsRef.current, { stageMode });
      }
    }

    // Final 10-second accelerating pulse + SIGNAL DARK drop at T=0
    const slots = buildFinalCountdownSchedule({
      waveEndsAtMs: w.endsAtMs,
      serverNowMs: syncedNow,
    });
    for (const slot of slots) {
      const key = `wave:${w.waveNumber}:slot:${slot.slotKey}`;
      timersRef.current.push(
        setTimeout(() => {
          if (slot.kind !== 'WAVE_END_DARK' && !prefsRef.current.countdownTicksEnabled) {
            return;
          }
          if (dedup.claim(key)) {
            triggerSensoryCue(slot.kind, prefsRef.current, { stageMode });
          }
        }, slot.delayMs)
      );
    }

    return clearScheduled;
  }, [
    gameState?.activeWave,
    gameState?.phase,
    clockOffsetMs,
    stageMode,
    clearScheduled,
  ]);

  // Diff phase & player private state (silent baseline on initial mount!)
  useEffect(() => {
    if (!gameState) return;
    const prev = prevStateRef.current;
    const currPhase = gameState.phase;
    const currTags = player?.tagsCount ?? 0;
    const currTarget = player?.target?.publicCode ?? player?.target?.displayName ?? null;
    const currRestricted = Boolean(player?.isRestricted);
    const currWarning = player?.activeWarning?.warningId ?? null;
    const currStatus = player?.status ?? null;
    const currYellow = Boolean(player?.yellowZoneState?.active);

    if (!baselineReadyRef.current) {
      // Initial snapshot baseline — never blast fake sounds on page refresh
      baselineReadyRef.current = true;
      prevStateRef.current = {
        phase: currPhase,
        tagsCount: currTags,
        targetCode: currTarget,
        isRestricted: currRestricted,
        warningId: currWarning,
        status: currStatus,
        yellowActive: currYellow,
      };
      return;
    }

    const dedup = dedupRef.current;

    if (prev.phase !== currPhase) {
      if (currPhase === 'PAUSED') {
        clearScheduled();
      } else if (currPhase === 'FINALE_1V1' && dedup.claim(`phase:finale:${gameState.phaseStartedAtMs}`)) {
        triggerSensoryCue('FINALE_1V1_ENTER', prefsRef.current, { stageMode });
      } else if (currPhase === 'ENDED' && dedup.claim(`phase:ended:${gameState.phaseStartedAtMs}`)) {
        const won = Boolean(player?.status === 'ALIVE' && stageMode === false);
        triggerSensoryCue('CHAMPION_END', prefsRef.current, { stageMode, winner: won });
      }
    }

    if (player && !stageMode) {
      if (currTags > prev.tagsCount && dedup.claim(`tag:${currTags}`)) {
        triggerSensoryCue('TAG_SCORED', prefsRef.current);
      } else if (
        prev.targetCode &&
        currTarget &&
        currTarget !== prev.targetCode &&
        currTags === prev.tagsCount &&
        currStatus === 'ALIVE' &&
        dedup.claim(`reassign:${currTarget}`)
      ) {
        triggerSensoryCue('TARGET_REASSIGNED', prefsRef.current);
      }

      if (
        (!prev.isRestricted && currRestricted && dedup.claim(`restrict:${Date.now() >> 12}`)) ||
        (currWarning && currWarning !== prev.warningId && dedup.claim(`warn:${currWarning}`))
      ) {
        triggerSensoryCue('RESTRICTED_OR_WARNING', prefsRef.current);
      }

      if (
        prev.status === 'ALIVE' &&
        (currStatus === 'ELIMINATED' || currStatus === 'DISQUALIFIED') &&
        dedup.claim(`elim:${currStatus}`)
      ) {
        triggerSensoryCue('ELIMINATED', prefsRef.current);
      }

      if (!prev.yellowActive && currYellow && dedup.claim(`yellow:enter:${player.yellowZoneState?.startedAtMs ?? 0}`)) {
        triggerSensoryCue('YELLOW_ZONE_ENTER', prefsRef.current);
      } else if (prev.yellowActive && !currYellow && currStatus === 'ALIVE' && dedup.claim(`yellow:exit:${Date.now() >> 10}`)) {
        triggerSensoryCue('YELLOW_ZONE_EXIT_SAFE', prefsRef.current);
      }
    }

    prevStateRef.current = {
      phase: currPhase,
      tagsCount: currTags,
      targetCode: currTarget,
      isRestricted: currRestricted,
      warningId: currWarning,
      status: currStatus,
      yellowActive: currYellow,
    };
  }, [gameState, player, stageMode, clearScheduled]);

  // Schedule final 5s accelerating amber ticks while inside an active Yellow Zone
  useEffect(() => {
    const yz = player?.yellowZoneState;
    if (!yz?.active || yz.frozenRemainingMs || stageMode) return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const syncedNow = Date.now() + clockOffsetMs;
    const dedup = dedupRef.current;
    for (const sec of [5, 4, 3, 2, 1]) {
      const targetMs = yz.expiresAtMs - sec * 1000;
      const delay = targetMs - syncedNow;
      if (delay >= -50) {
        const key = `yellow:tick:${yz.startedAtMs}:${sec}`;
        timers.push(
          setTimeout(() => {
            if (dedup.claim(key) && prefsRef.current.countdownTicksEnabled) {
              triggerSensoryCue('YELLOW_ZONE_TICK_FINAL_5S', prefsRef.current);
            }
          }, Math.max(0, delay))
        );
      }
    }
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [player?.yellowZoneState, clockOffsetMs, stageMode]);

  return { prefs, updatePrefs, preRollRemainingMs };
}
