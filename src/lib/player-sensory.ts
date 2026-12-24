'use client';

import {
  getAudioStatus,
  scheduleChampionChord,
  scheduleClickTick,
  scheduleDescendingDrop,
  scheduleDoubleBuzz,
  scheduleHarmonicChime,
  schedulePulsePair,
  scheduleSubSwell,
  scheduleWaveHorn,
  setMasterMuted,
  setMasterVolume,
  unlockAudio,
} from '@/lib/audio-core';
import {
  DEFAULT_SENSORY_PREFS,
  parseSensoryPrefs,
  SENSORY_PREFS_STORAGE_KEY,
  type SensoryPreferences,
} from '@/lib/sensory-scheduler';

// ==============================================================================
// BLACKOUT // PLAYER & STAGE SENSORY ENGINE
// Distinct stealth-recognizable Audio + Haptic + Screen-Edge Visual Pulse cues.
// ZERO external MP3/WAV URLs, reduced-motion safe, iOS Vibration API guarded.
// ==============================================================================

export type SensoryCueId =
  | 'WAVE_PREROLL'
  | 'WAVE_START'
  | 'WAVE_TICK_SLOW'
  | 'WAVE_TICK_FAST'
  | 'WAVE_END_DARK'
  | 'WAVE_LATE_JOIN'
  | 'TAG_SCORED'
  | 'TARGET_REASSIGNED'
  | 'RESTRICTED_OR_WARNING'
  | 'YELLOW_ZONE_ENTER'
  | 'YELLOW_ZONE_TICK_FINAL_5S'
  | 'YELLOW_ZONE_EXIT_SAFE'
  | 'ELIMINATED'
  | 'FINALE_1V1_ENTER'
  | 'CHAMPION_END'
  | 'TEST_PULSE';

export interface VisualPulseEvent {
  id: number;
  cueId: SensoryCueId;
  color: 'AMBER' | 'CRIMSON' | 'EMERALD' | 'TITANIUM' | 'OBSIDIAN';
  durationMs: number;
  label?: string;
}

type PulseListener = (event: VisualPulseEvent) => void;

const HAPTIC_PATTERNS: Record<SensoryCueId, number[]> = {
  WAVE_PREROLL: [30],
  WAVE_START: [90, 60, 90, 60, 150],
  WAVE_TICK_SLOW: [20],
  WAVE_TICK_FAST: [25],
  WAVE_END_DARK: [120, 40, 40],
  WAVE_LATE_JOIN: [45],
  TAG_SCORED: [40, 40, 100],
  TARGET_REASSIGNED: [50, 50, 50],
  RESTRICTED_OR_WARNING: [140, 60, 140, 60, 140],
  YELLOW_ZONE_ENTER: [90, 50, 90],
  YELLOW_ZONE_TICK_FINAL_5S: [30],
  YELLOW_ZONE_EXIT_SAFE: [40, 30, 40],
  ELIMINATED: [200, 80, 280],
  FINALE_1V1_ENTER: [120, 90, 180],
  CHAMPION_END: [60, 40, 60, 40, 180],
  TEST_PULSE: [60, 50, 90],
};

const VISUAL_MAP: Record<
  SensoryCueId,
  { color: VisualPulseEvent['color']; durationMs: number; label?: string }
> = {
  WAVE_PREROLL: { color: 'AMBER', durationMs: 420 },
  WAVE_START: { color: 'AMBER', durationMs: 950, label: 'TARGET SIGNAL LIVE' },
  WAVE_TICK_SLOW: { color: 'AMBER', durationMs: 200 },
  WAVE_TICK_FAST: { color: 'CRIMSON', durationMs: 220 },
  WAVE_END_DARK: { color: 'OBSIDIAN', durationMs: 900, label: 'SIGNAL DARK' },
  WAVE_LATE_JOIN: { color: 'AMBER', durationMs: 320 },
  TAG_SCORED: { color: 'EMERALD', durationMs: 650, label: 'TAG VERIFIED' },
  TARGET_REASSIGNED: { color: 'TITANIUM', durationMs: 520, label: 'CONTRACT UPDATED' },
  RESTRICTED_OR_WARNING: { color: 'CRIMSON', durationMs: 950, label: 'EVENT CONTROL ALERT' },
  YELLOW_ZONE_ENTER: { color: 'AMBER', durationMs: 900, label: 'YELLOW WARNING ZONE' },
  YELLOW_ZONE_TICK_FINAL_5S: { color: 'CRIMSON', durationMs: 220 },
  YELLOW_ZONE_EXIT_SAFE: { color: 'EMERALD', durationMs: 650, label: 'ZONE CLEARED' },
  ELIMINATED: { color: 'CRIMSON', durationMs: 1200, label: 'SIGNAL LOST' },
  FINALE_1V1_ENTER: { color: 'CRIMSON', durationMs: 1100, label: 'FINAL 1v1' },
  CHAMPION_END: { color: 'TITANIUM', durationMs: 1400 },
  TEST_PULSE: { color: 'TITANIUM', durationMs: 550, label: 'SYNC PULSE OK' },
};

const pulseListeners = new Set<PulseListener>();
let pulseCounter = 0;

export function subscribeVisualPulse(listener: PulseListener): () => void {
  pulseListeners.add(listener);
  return () => {
    pulseListeners.delete(listener);
  };
}

export function emitVisualPulse(cueId: SensoryCueId): void {
  const cfg = VISUAL_MAP[cueId];
  pulseCounter += 1;
  const ev: VisualPulseEvent = {
    id: pulseCounter,
    cueId,
    color: cfg.color,
    durationMs: cfg.durationMs,
    label: cfg.label,
  };
  for (const fn of pulseListeners) fn(ev);
}

export function isHapticsSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

export function triggerHaptic(pattern: number[]): void {
  if (!isHapticsSupported()) return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Gracefully ignore blocked/unsupported browsers
  }
}

export function loadSensoryPrefs(): SensoryPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_SENSORY_PREFS };
  try {
    const raw = window.localStorage.getItem(SENSORY_PREFS_STORAGE_KEY);
    return parseSensoryPrefs(raw);
  } catch {
    return { ...DEFAULT_SENSORY_PREFS };
  }
}

export function saveSensoryPrefs(prefs: SensoryPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    // Non-sensitive UI accessibility preference only — zero auth, token, or location data
    window.localStorage.setItem(SENSORY_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function applyAudioProfile(prefs: SensoryPreferences): void {
  if (prefs.mode !== 'SOUND_AND_HAPTICS') {
    setMasterMuted(true);
    return;
  }
  setMasterMuted(false);
  setMasterVolume(prefs.volumeProfile === 'EARBUD_35' ? 0.35 : 0.75);
}

export function unlockSensoryAudio(prefs: SensoryPreferences): ReturnType<typeof getAudioStatus> {
  applyAudioProfile(prefs);
  return unlockAudio();
}

export function triggerSensoryCue(
  cueId: SensoryCueId,
  prefs: SensoryPreferences,
  opts?: { stageMode?: boolean; winner?: boolean; startOffsetSec?: number }
): void {
  if (prefs.visualPulseEnabled) {
    emitVisualPulse(cueId);
  }

  if (prefs.mode === 'OFF') return;

  if (prefs.mode === 'HAPTICS_ONLY' || prefs.mode === 'SOUND_AND_HAPTICS') {
    triggerHaptic(HAPTIC_PATTERNS[cueId]);
  }

  if (prefs.mode !== 'SOUND_AND_HAPTICS') return;

  applyAudioProfile(prefs);
  const startOffsetSec = opts?.startOffsetSec ?? 0;
  const stage = Boolean(opts?.stageMode);

  switch (cueId) {
    case 'WAVE_PREROLL':
      scheduleSubSwell({ startOffsetSec, durationSec: 0.25, startFreq: 320, peakFreq: 480, gainPeak: 0.11 });
      break;
    case 'WAVE_START':
      if (stage) {
        scheduleWaveHorn({ startOffsetSec, durationSec: 2.8, gainScale: 1 });
      } else {
        scheduleWaveHorn({ startOffsetSec, durationSec: 1.4, gainScale: 0.7 });
      }
      break;
    case 'WAVE_TICK_SLOW':
      scheduleClickTick({ startOffsetSec, freq: 720, durationSec: 0.08, gainPeak: stage ? 0.2 : 0.14 });
      break;
    case 'WAVE_TICK_FAST':
      scheduleClickTick({ startOffsetSec, freq: 980, durationSec: 0.075, gainPeak: stage ? 0.26 : 0.19 });
      break;
    case 'WAVE_END_DARK':
      scheduleDescendingDrop({
        startOffsetSec,
        durationSec: stage ? 1.05 : 0.85,
        startFreq: 165,
        endFreq: 32,
        gainPeak: stage ? 0.45 : 0.34,
      });
      break;
    case 'WAVE_LATE_JOIN':
      scheduleSubSwell({ startOffsetSec, durationSec: 0.35, startFreq: 180, peakFreq: 140, gainPeak: 0.14 });
      break;
    case 'TAG_SCORED':
      scheduleHarmonicChime({ startOffsetSec, freqs: [523.25, 659.25], stepSec: 0.09, gainPeak: 0.22 });
      break;
    case 'TARGET_REASSIGNED':
      scheduleHarmonicChime({ startOffsetSec, freqs: [392.0, 392.0], stepSec: 0.12, gainPeak: 0.14 });
      break;
    case 'RESTRICTED_OR_WARNING':
      scheduleDoubleBuzz({ startOffsetSec, gainPeak: 0.22 });
      break;
    case 'YELLOW_ZONE_ENTER':
      scheduleHarmonicChime({ startOffsetSec, freqs: [440, 370], stepSec: 0.11, gainPeak: 0.2 });
      break;
    case 'YELLOW_ZONE_TICK_FINAL_5S':
      scheduleClickTick({ startOffsetSec, freq: 880, durationSec: 0.08, gainPeak: 0.19 });
      break;
    case 'YELLOW_ZONE_EXIT_SAFE':
      scheduleHarmonicChime({ startOffsetSec, freqs: [523.25, 783.99], stepSec: 0.08, gainPeak: 0.16 });
      break;
    case 'ELIMINATED':
      scheduleDescendingDrop({
        startOffsetSec,
        durationSec: stage ? 0.7 : 1.15,
        startFreq: 240,
        endFreq: 48,
        type: 'triangle',
        gainPeak: stage ? 0.38 : 0.3,
      });
      break;
    case 'FINALE_1V1_ENTER':
      schedulePulsePair({ startOffsetSec, gainPeak: 0.36, gapSec: 0.26 });
      break;
    case 'CHAMPION_END':
      if (opts?.winner || stage) {
        scheduleChampionChord({ startOffsetSec, durationSec: 3.4, gainPeak: 0.11 });
      } else {
        scheduleSubSwell({ startOffsetSec, durationSec: 1.4, startFreq: 196, peakFreq: 130.81, gainPeak: 0.12 });
      }
      break;
    case 'TEST_PULSE':
      scheduleHarmonicChime({ startOffsetSec, freqs: [440, 587.33], stepSec: 0.08, gainPeak: 0.18 });
      break;
  }
}
