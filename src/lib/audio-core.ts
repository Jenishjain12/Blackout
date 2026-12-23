// ==============================================================================
// BLACKOUT // SHARED PROCEDURAL WEB AUDIO DSP CORE
// Pure Web Audio API synthesis — ZERO external MP3/WAV/OGG assets!
// Master chain: masterGain -> DynamicsCompressorNode (limiter) -> destination
// Safe for SSR, tinny phone speakers, and outdoor PA mixers.
// ==============================================================================

export type AudioEngineStatus = 'UNINITIALIZED' | 'LOCKED' | 'READY' | 'UNSUPPORTED';

let sharedCtx: AudioContext | null = null;
let sharedMasterGain: GainNode | null = null;
let sharedCompressor: DynamicsCompressorNode | null = null;
let currentMasterGain = 0.75;
let currentMuted = false;
let visibilityBound = false;

function getAudioCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext || w.webkitAudioContext || null;
}

export function getAudioStatus(): AudioEngineStatus {
  if (typeof window === 'undefined') return 'UNINITIALIZED';
  if (!getAudioCtor()) return 'UNSUPPORTED';
  if (!sharedCtx) return 'UNINITIALIZED';
  if (sharedCtx.state === 'running') return 'READY';
  return 'LOCKED';
}

export function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AC = getAudioCtor();
  if (!AC) return null;

  if (!sharedCtx) {
    try {
      sharedCtx = new AC();
      sharedCompressor = sharedCtx.createDynamicsCompressor();
      sharedCompressor.threshold.setValueAtTime(-12, sharedCtx.currentTime);
      sharedCompressor.knee.setValueAtTime(12, sharedCtx.currentTime);
      sharedCompressor.ratio.setValueAtTime(8, sharedCtx.currentTime);
      sharedCompressor.attack.setValueAtTime(0.003, sharedCtx.currentTime);
      sharedCompressor.release.setValueAtTime(0.18, sharedCtx.currentTime);

      sharedMasterGain = sharedCtx.createGain();
      sharedMasterGain.gain.setValueAtTime(
        currentMuted ? 0 : currentMasterGain,
        sharedCtx.currentTime
      );
      sharedMasterGain.connect(sharedCompressor);
      sharedCompressor.connect(sharedCtx.destination);
    } catch {
      return null;
    }
  }

  if (!visibilityBound && typeof document !== 'undefined') {
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        resumeIfSuspended();
      }
    });
  }

  return sharedCtx;
}

export function getMasterDestination(): AudioNode | null {
  const ctx = getAudioContext();
  if (!ctx || !sharedMasterGain) return null;
  return sharedMasterGain;
}

export function setMasterVolume(volume: number): void {
  currentMasterGain = Math.max(0, Math.min(1, volume));
  if (sharedMasterGain && sharedCtx && !currentMuted) {
    sharedMasterGain.gain.setValueAtTime(currentMasterGain, sharedCtx.currentTime);
  }
}

export function setMasterMuted(muted: boolean): void {
  currentMuted = muted;
  if (sharedMasterGain && sharedCtx) {
    sharedMasterGain.gain.setValueAtTime(muted ? 0 : currentMasterGain, sharedCtx.currentTime);
  }
}

export function resumeIfSuspended(): void {
  if (!sharedCtx) return;
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => undefined);
  }
}

/**
 * Call inside a user gesture handler (button tap) to reliably unlock Web Audio
 * across iOS Safari, Android Chrome, and desktop browsers.
 */
export function unlockAudio(): AudioEngineStatus {
  const ctx = getAudioContext();
  if (!ctx) return getAudioStatus();
  try {
    // 1-sample silent buffer reliably unlocks iOS WebKit audio session
    const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // ignore
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  return ctx.state === 'running' ? 'READY' : 'LOCKED';
}

// ==============================================================================
// REUSABLE DSP PRIMITIVES (returns OscillatorNodes so callers can cancel cleanly)
// ==============================================================================

export interface ScheduledNodeHandle {
  cancel: () => void;
}

function makeGainScale(destGainScale = 1): number {
  return Math.max(0, Math.min(1.2, destGainScale));
}

export function scheduleSubSwell(opts: {
  startOffsetSec?: number;
  durationSec?: number;
  startFreq?: number;
  peakFreq?: number;
  gainPeak?: number;
  type?: OscillatorType;
}): ScheduledNodeHandle | null {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return null;

  const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0);
  const dur = Math.max(0.15, opts.durationSec ?? 1.2);
  const peak = makeGainScale(opts.gainPeak ?? 0.28);

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.startFreq ?? 62, t);
  if (opts.peakFreq) {
    osc.frequency.exponentialRampToValueAtTime(opts.peakFreq, t + dur * 0.65);
  }
  gain.gain.setValueAtTime(0.0008, t);
  gain.gain.linearRampToValueAtTime(peak, t + dur * 0.22);
  gain.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.04);

  return {
    cancel: () => {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    },
  };
}

export function scheduleWaveHorn(opts: {
  startOffsetSec?: number;
  durationSec?: number;
  gainScale?: number;
}): ScheduledNodeHandle[] {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return [];

  const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0);
  const dur = opts.durationSec ?? 2.8;
  const gs = makeGainScale(opts.gainScale ?? 1);
  const handles: ScheduledNodeHandle[] = [];

  for (const [freq, basePeak] of [
    [55, 0.42],
    [82.4, 0.22],
    [110, 0.14],
  ]) {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(140, t);
    filter.frequency.exponentialRampToValueAtTime(420, t + dur * 0.5);
    filter.frequency.exponentialRampToValueAtTime(120, t + dur);

    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(basePeak * gs, t + dur * 0.18);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    osc.connect(filter);
    filter.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.08);
    handles.push({
      cancel: () => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      },
    });
  }

  return handles;
}

export function scheduleClickTick(opts: {
  startOffsetSec?: number;
  freq?: number;
  durationSec?: number;
  gainPeak?: number;
  type?: OscillatorType;
}): ScheduledNodeHandle | null {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return null;

  const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0);
  const dur = opts.durationSec ?? 0.085;
  const peak = makeGainScale(opts.gainPeak ?? 0.18);

  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = opts.type ?? 'square';
  osc.frequency.setValueAtTime(opts.freq ?? 780, t);

  filter.type = 'highpass';
  filter.frequency.setValueAtTime(320, t);

  gain.gain.setValueAtTime(0.0008, t);
  gain.gain.linearRampToValueAtTime(peak, t + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0008, t + dur);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.03);

  return {
    cancel: () => {
      try {
        osc.stop();
      } catch {
        // ignore
      }
    },
  };
}

export function scheduleHarmonicChime(opts: {
  startOffsetSec?: number;
  freqs?: number[];
  stepSec?: number;
  gainPeak?: number;
}): ScheduledNodeHandle[] {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return [];

  const freqs = opts.freqs ?? [523.25, 659.25];
  const step = opts.stepSec ?? 0.09;
  const peak = makeGainScale(opts.gainPeak ?? 0.2);
  const handles: ScheduledNodeHandle[] = [];

  freqs.forEach((f, idx) => {
    const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0) + idx * step;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.45);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + 0.5);
    handles.push({
      cancel: () => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      },
    });
  });

  return handles;
}

export function scheduleDescendingDrop(opts: {
  startOffsetSec?: number;
  durationSec?: number;
  startFreq?: number;
  endFreq?: number;
  gainPeak?: number;
  type?: OscillatorType;
}): ScheduledNodeHandle | null {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return null;

  const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0);
  const dur = opts.durationSec ?? 0.9;
  const peak = makeGainScale(opts.gainPeak ?? 0.36);

  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.startFreq ?? 165, t);
  osc.frequency.exponentialRampToValueAtTime(opts.endFreq ?? 34, t + dur * 0.92);
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

  osc.connect(g);
  g.connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.05);

  return {
    cancel: () => {
      try {
        osc.stop();
      } catch {
        // ignore
      }
    },
  };
}

export function schedulePulsePair(opts: {
  startOffsetSec?: number;
  gainPeak?: number;
  gapSec?: number;
}): ScheduledNodeHandle[] {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return [];

  const peak = makeGainScale(opts.gainPeak ?? 0.34);
  const gap = opts.gapSec ?? 0.24;
  const handles: ScheduledNodeHandle[] = [];

  for (const [offset, startFreq] of [
    [0, 64],
    [gap, 52],
  ]) {
    const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0) + offset;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.16);
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + 0.2);
    handles.push({
      cancel: () => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      },
    });
  }

  return handles;
}

export function scheduleChampionChord(opts: {
  startOffsetSec?: number;
  durationSec?: number;
  gainPeak?: number;
  freqs?: number[];
}): ScheduledNodeHandle[] {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return [];

  const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0);
  const dur = opts.durationSec ?? 3.4;
  const peak = makeGainScale(opts.gainPeak ?? 0.1);
  const freqs = opts.freqs ?? [130.81, 196.0, 261.63, 329.63, 392.0];
  const handles: ScheduledNodeHandle[] = [];

  for (const f of freqs) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.42);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.08);
    handles.push({
      cancel: () => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      },
    });
  }

  return handles;
}

export function scheduleDoubleBuzz(opts: {
  startOffsetSec?: number;
  gainPeak?: number;
}): ScheduledNodeHandle[] {
  const ctx = getAudioContext();
  const dest = getMasterDestination();
  if (!ctx || !dest) return [];

  const peak = makeGainScale(opts.gainPeak ?? 0.2);
  const handles: ScheduledNodeHandle[] = [];

  for (const offset of [0, 0.18]) {
    const t = ctx.currentTime + Math.max(0, opts.startOffsetSec ?? 0) + offset;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(210, t);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(620, t);
    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.14);
    osc.connect(filter);
    filter.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + 0.16);
    handles.push({
      cancel: () => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      },
    });
  }

  return handles;
}
