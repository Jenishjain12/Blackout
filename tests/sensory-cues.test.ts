import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildFinalCountdownSchedule,
  computeCueDelayMs,
  computeRttMidpointOffsetMs,
  CueDeduplicator,
  DEFAULT_SENSORY_PREFS,
  medianOfNumbers,
  parseSensoryPrefs,
  SENSORY_PREFS_STORAGE_KEY,
  shouldFireWaveOpening,
} from '@/lib/sensory-scheduler';
import { resolveTargetLocationMode } from '@/lib/gps-service';
import { GET as getHealthTime } from '@/app/api/health/time/route';

describe('Clock-Synced Web Audio Wave Alarms, Haptics & Pre-Roll Engine', () => {
  it('1. computes accurate RTT midpoint clock offsets, medians, and cue delays', () => {
    const offsetPos = computeRttMidpointOffsetMs({
      sentAtMs: 1000,
      receivedAtMs: 1100, // 100ms RTT -> midpoint at 1050ms local
      serverNowMs: 2050, // server is +1000ms ahead of local
    });
    expect(offsetPos).toBe(1000);

    const offsetNeg = computeRttMidpointOffsetMs({
      sentAtMs: 2000,
      receivedAtMs: 2060,
      serverNowMs: 1530, // server is -500ms behind local
    });
    expect(offsetNeg).toBe(-500);

    expect(medianOfNumbers([120, -40, 10])).toBe(10);
    expect(medianOfNumbers([10, 20, 30, 40])).toBe(25);

    expect(computeCueDelayMs(5000, 1000, 1000)).toBe(3000);
    expect(computeCueDelayMs(5000, -500, 3000)).toBe(2500);
    expect(computeCueDelayMs(1000, 0, 5000)).toBe(0);
  });

  it('2. selects correct wave opening decision for pre-roll, immediate, and late-join phones', () => {
    expect(
      shouldFireWaveOpening({ targetStartMs: 10_000, serverNowMs: 7_000 })
    ).toBe('SCHEDULE_PREROLL_AND_START');
    expect(
      shouldFireWaveOpening({ targetStartMs: 10_000, serverNowMs: 11_500 })
    ).toBe('FIRE_NOW');
    expect(
      shouldFireWaveOpening({ targetStartMs: 10_000, serverNowMs: 18_000 })
    ).toBe('LATE_JOIN_SOFT_TICK');
  });

  it('3. builds exact 14-slot accelerating final 10s countdown and filters past slots', () => {
    const end = 50_000;
    const full = buildFinalCountdownSchedule({ waveEndsAtMs: end, serverNowMs: 30_000 });
    expect(full.length).toBe(14);
    expect(full.filter((s) => s.kind === 'WAVE_TICK_SLOW')).toHaveLength(7);
    expect(full.filter((s) => s.kind === 'WAVE_TICK_FAST')).toHaveLength(6);
    expect(full.filter((s) => s.kind === 'WAVE_END_DARK')).toHaveLength(1);
    expect(full[full.length - 1].delayMs).toBe(20_000);

    // Mid-countdown at T-2.2s -> only 2.0, 1.5, 1.0, 0.5, 0.0 remain!
    const late = buildFinalCountdownSchedule({ waveEndsAtMs: end, serverNowMs: end - 2_200 });
    expect(late.map((s) => s.slotKey)).toEqual(['2.0', '1.5', '1.0', '0.5', '0.0']);
    expect(late.every((s) => s.delayMs <= 2_200)).toBe(true);
  });

  it('4. deduplicates repeated triggers cleanly and supports prefix clearing', () => {
    const dedup = new CueDeduplicator();
    expect(dedup.claim('wave:3:start')).toBe(true);
    expect(dedup.claim('wave:3:start')).toBe(false);
    expect(dedup.claim('tag:2')).toBe(true);
    expect(dedup.claim('tag:2')).toBe(false);

    dedup.clearPrefix('wave:3:');
    expect(dedup.claim('wave:3:start')).toBe(true);
    expect(dedup.has('tag:2')).toBe(true);
  });

  it('5. hides target GPS strictly during pre-roll before wave.startedAtMs', () => {
    const preRoll = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: {
        status: 'ACTIVE',
        startedAtMs: 10_000,
        endsAtMs: 40_000,
        waveNumber: 1,
      },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 8_000, // still in 3s pre-roll!
    });
    expect(preRoll.mode).toBe('HIDDEN_DARK');
    expect(preRoll.waveActive).toBe(false);

    const live = resolveTargetLocationMode({
      callerStatus: 'ALIVE',
      callerRestricted: false,
      hunterVisibilityMode: 'WAVE_ONLY_LIVE',
      activeWave: {
        status: 'ACTIVE',
        startedAtMs: 10_000,
        endsAtMs: 40_000,
        waveNumber: 1,
      },
      waveEndLastPinGraceSeconds: 0,
      nowMs: 10_000,
    });
    expect(live.mode).toBe('LIVE_TARGET_WAVE');
    expect(live.waveActive).toBe(true);
  });

  it('6. handles missing/legacy startsAt gracefully without throwing NaN', () => {
    expect(
      shouldFireWaveOpening({ targetStartMs: undefined, serverNowMs: 10_000 })
    ).toBe('FIRE_NOW');
    expect(
      buildFinalCountdownSchedule({ waveEndsAtMs: undefined, serverNowMs: 10_000 })
    ).toEqual([]);
    expect(computeCueDelayMs(Number.NaN, 0, 1000)).toBe(0);
  });

  it('7. falls back safely on corrupted sensory prefs and stores only non-sensitive UI keys', () => {
    expect(parseSensoryPrefs('{bad-json')).toEqual(DEFAULT_SENSORY_PREFS);
    expect(parseSensoryPrefs(null)).toEqual(DEFAULT_SENSORY_PREFS);
    expect(DEFAULT_SENSORY_PREFS.mode).toBe('HAPTICS_ONLY');
    expect(SENSORY_PREFS_STORAGE_KEY).toBe('blackout_ui_sensory_v1');

    const keys = Object.keys(DEFAULT_SENSORY_PREFS);
    for (const bad of ['token', 'uid', 'lat', 'lng', 'pin', 'password']) {
      expect(keys).not.toContain(bad);
    }

    expect(
      parseSensoryPrefs(
        JSON.stringify({
          mode: 'SOUND_AND_HAPTICS',
          volumeProfile: 'NORMAL_75',
          visualPulseEnabled: false,
          countdownTicksEnabled: true,
        })
      )
    ).toEqual({
      mode: 'SOUND_AND_HAPTICS',
      volumeProfile: 'NORMAL_75',
      visualPulseEnabled: false,
      countdownTicksEnabled: true,
    });
  });

  it('8. /api/health/time returns numeric serverNow with Cache-Control: no-store', async () => {
    const res = await getHealthTime();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const json = (await res.json()) as { serverNow: number; serverTimeMs: number };
    expect(typeof json.serverNow).toBe('number');
    expect(json.serverNow).toBeGreaterThan(1_700_000_000_000);
  });

  it('9. guarantees zero external MP3/WAV/OGG URLs in audio-core, player-sensory, replay-audio, and caster-audio', () => {
    for (const file of [
      'src/lib/audio-core.ts',
      'src/lib/player-sensory.ts',
      'src/lib/replay-audio.ts',
      'src/lib/caster-audio.ts',
    ]) {
      const content = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(content).not.toMatch(/https?:\/\/.*\.(mp3|wav|ogg)/i);
      expect(content).not.toMatch(/new Audio\(/i);
    }

    const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src/hooks/usePlayerSensory.ts'), 'utf8');
    expect(hookSrc).toContain('baselineReadyRef');
    expect(hookSrc).toContain('clearScheduled');
    expect(hookSrc).toContain("mode: 'OFF'"); // stageMode defaults strictly muted
  });
});
