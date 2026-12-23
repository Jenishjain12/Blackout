// ==============================================================================
// BLACKOUT // PURE CLOCK-SYNC & WAVE CUE SCHEDULER (UNIT-TESTABLE)
// Zero browser APIs, zero Firestore imports, deterministic math.
// ==============================================================================

// Non-sensitive UI accessibility preference only — zero auth, token, or location data
export const SENSORY_PREFS_STORAGE_KEY = 'blackout_ui_sensory_v1';

export type SensoryMode = 'OFF' | 'HAPTICS_ONLY' | 'SOUND_AND_HAPTICS';
export type VolumeProfile = 'EARBUD_35' | 'NORMAL_75';

export interface SensoryPreferences {
  mode: SensoryMode;
  volumeProfile: VolumeProfile;
  visualPulseEnabled: boolean;
  countdownTicksEnabled: boolean;
}

export const DEFAULT_SENSORY_PREFS: SensoryPreferences = {
  mode: 'HAPTICS_ONLY', // stealth-safe default; audio strictly opt-in!
  volumeProfile: 'EARBUD_35',
  visualPulseEnabled: true,
  countdownTicksEnabled: true,
};

export function parseSensoryPrefs(raw: string | null | undefined): SensoryPreferences {
  if (!raw) return { ...DEFAULT_SENSORY_PREFS };
  try {
    const parsed = JSON.parse(raw) as Partial<SensoryPreferences> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SENSORY_PREFS };

    const mode: SensoryMode =
      parsed.mode === 'OFF' ||
      parsed.mode === 'HAPTICS_ONLY' ||
      parsed.mode === 'SOUND_AND_HAPTICS'
        ? parsed.mode
        : DEFAULT_SENSORY_PREFS.mode;
    const volumeProfile: VolumeProfile =
      parsed.volumeProfile === 'EARBUD_35' || parsed.volumeProfile === 'NORMAL_75'
        ? parsed.volumeProfile
        : DEFAULT_SENSORY_PREFS.volumeProfile;

    return {
      mode,
      volumeProfile,
      visualPulseEnabled:
        typeof parsed.visualPulseEnabled === 'boolean'
          ? parsed.visualPulseEnabled
          : DEFAULT_SENSORY_PREFS.visualPulseEnabled,
      countdownTicksEnabled:
        typeof parsed.countdownTicksEnabled === 'boolean'
          ? parsed.countdownTicksEnabled
          : DEFAULT_SENSORY_PREFS.countdownTicksEnabled,
    };
  } catch {
    return { ...DEFAULT_SENSORY_PREFS };
  }
}

export function computeRttMidpointOffsetMs(input: {
  sentAtMs: number;
  receivedAtMs: number;
  serverNowMs: number;
}): number {
  const rtt = Math.max(0, input.receivedAtMs - input.sentAtMs);
  const estimatedServerNow = input.serverNowMs + rtt / 2;
  return estimatedServerNow - input.receivedAtMs;
}

export function medianOfNumbers(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeCueDelayMs(
  targetServerMs: number,
  clockOffsetMs: number,
  localNowMs: number = Date.now()
): number {
  if (!Number.isFinite(targetServerMs) || !Number.isFinite(clockOffsetMs)) return 0;
  const syncedServerNow = localNowMs + clockOffsetMs;
  return Math.max(0, Math.round(targetServerMs - syncedServerNow));
}

export type WaveOpeningDecision =
  | 'SCHEDULE_PREROLL_AND_START'
  | 'FIRE_NOW'
  | 'LATE_JOIN_SOFT_TICK';

/**
 * Prevents phones unlocked late during an active wave from blasting a delayed
 * opening horn several seconds after everyone else heard it.
 */
export function shouldFireWaveOpening(input: {
  targetStartMs: number | null | undefined;
  serverNowMs: number;
  lateJoinCutoffMs?: number;
}): WaveOpeningDecision {
  const cutoff = input.lateJoinCutoffMs ?? 2500;
  const startMs = input.targetStartMs;
  if (typeof startMs !== 'number' || !Number.isFinite(startMs)) {
    return 'FIRE_NOW';
  }
  const deltaFromStart = input.serverNowMs - startMs;
  if (deltaFromStart < 0) return 'SCHEDULE_PREROLL_AND_START';
  if (deltaFromStart <= cutoff) return 'FIRE_NOW';
  return 'LATE_JOIN_SOFT_TICK';
}

export type CountdownSlotKind = 'WAVE_TICK_SLOW' | 'WAVE_TICK_FAST' | 'WAVE_END_DARK';

export interface CountdownSlot {
  slotKey: string;
  kind: CountdownSlotKind;
  targetServerMs: number;
  secondsRemaining: number;
  delayMs: number;
}

/**
 * Generates exact timestamps for the final 10-second accelerating countdown:
 *  - T-10s..T-4s: 1 Hz crisp ticks (7 ticks)
 *  - T-3.0s..T-0.5s: 2 Hz tighter ticks (6 ticks)
 *  - T-0.0s: SIGNAL_DARK_DROP
 * Filters out slots already in the past relative to `serverNowMs`.
 */
export function buildFinalCountdownSchedule(input: {
  waveEndsAtMs: number | null | undefined;
  serverNowMs: number;
}): CountdownSlot[] {
  const { waveEndsAtMs, serverNowMs } = input;
  if (typeof waveEndsAtMs !== 'number' || !Number.isFinite(waveEndsAtMs)) return [];

  const offsetsSec = [
    ...Array.from({ length: 7 }, (_, i) => 10 - i), // 10, 9, 8, 7, 6, 5, 4
    3.0,
    2.5,
    2.0,
    1.5,
    1.0,
    0.5,
    0.0,
  ];

  const slots: CountdownSlot[] = [];
  for (const sec of offsetsSec) {
    const targetServerMs = Math.round(waveEndsAtMs - sec * 1000);
    const delayMs = targetServerMs - serverNowMs;
    if (delayMs < -50) continue; // already passed

    const kind: CountdownSlotKind =
      sec === 0
        ? 'WAVE_END_DARK'
        : sec <= 3.0
          ? 'WAVE_TICK_FAST'
          : 'WAVE_TICK_SLOW';
    slots.push({
      slotKey: `${sec.toFixed(1)}`,
      kind,
      targetServerMs,
      secondsRemaining: sec,
      delayMs: Math.max(0, delayMs),
    });
  }
  return slots;
}

/**
 * Deduplicates sensory triggers so React Strict Mode double-mounts, re-renders,
 * or Firestore reconnects never double-fire a horn or buzz.
 */
export class CueDeduplicator {
  private fired = new Set<string>();

  public claim(key: string): boolean {
    if (this.fired.has(key)) return false;
    this.fired.add(key);
    return true;
  }

  public has(key: string): boolean {
    return this.fired.has(key);
  }

  public clearPrefix(prefix: string): void {
    for (const k of this.fired) {
      if (k.startsWith(prefix)) this.fired.delete(k);
    }
  }

  public reset(): void {
    this.fired.clear();
  }
}
