import {
  getAudioStatus,
  scheduleChampionChord,
  scheduleClickTick,
  scheduleDescendingDrop,
  schedulePulsePair,
  scheduleWaveHorn,
  setMasterMuted,
  setMasterVolume,
  unlockAudio,
} from '@/lib/audio-core';

// ==============================================================================
// BLACKOUT // BUILT-IN WEB AUDIO PA SOUNDBOARD
// Thin wrapper over shared `audio-core.ts` (DynamicsCompressor limiter included).
// Zero external MP3/WAV URLs!
// ==============================================================================

class CasterSoundboardEngine {
  private pulseInterval: ReturnType<typeof setInterval> | null = null;
  public volume = 0.75;
  public muted = false;

  public unlock(): void {
    setMasterVolume(this.volume);
    setMasterMuted(this.muted);
    unlockAudio();
  }

  public isUnlocked(): boolean {
    return getAudioStatus() === 'READY';
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    setMasterVolume(this.volume);
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    setMasterMuted(m);
  }

  /** 1. WAVE HORN — Oppenheimer-style deep sub-bass radar swell (~2.8s) */
  public playWaveHorn(startOffsetSec = 0): void {
    this.unlock();
    scheduleWaveHorn({ startOffsetSec, durationSec: 2.8, gainScale: 1 });
  }

  /** 2. 10s COUNTDOWN — accelerating tactical ticks down to zero */
  public playCountdownTicks(startOffsetSec = 0): void {
    this.unlock();
    for (let i = 0; i < 10; i++) {
      scheduleClickTick({
        startOffsetSec: startOffsetSec + i * 0.65,
        freq: i === 9 ? 1040 : 620 + i * 32,
        durationSec: i === 9 ? 0.35 : 0.09,
        gainPeak: i === 9 ? 0.25 : 0.14,
      });
    }
  }

  /** 3. SIGNAL DARK — clean bass drop into silence (~1.0s) */
  public playSignalDark(startOffsetSec = 0): void {
    this.unlock();
    scheduleDescendingDrop({
      startOffsetSec,
      durationSec: 1.0,
      startFreq: 160,
      endFreq: 34,
      gainPeak: 0.45,
    });
  }

  /** 4. ELIMINATION — crisp muted sonar impact chime (~0.6s) */
  public playElimination(startOffsetSec = 0): void {
    this.unlock();
    scheduleDescendingDrop({
      startOffsetSec,
      durationSec: 0.6,
      startFreq: 240,
      endFreq: 52,
      type: 'triangle',
      gainPeak: 0.38,
    });
  }

  /** 5. FINAL 1v1 PULSE — looping slow heartbeat toggle */
  public toggleFinalePulse(): boolean {
    if (this.pulseInterval) {
      clearInterval(this.pulseInterval);
      this.pulseInterval = null;
      return false;
    }
    this.unlock();
    schedulePulsePair({ gainPeak: 0.36, gapSec: 0.24 });
    this.pulseInterval = setInterval(() => {
      schedulePulsePair({ gainPeak: 0.36, gapSec: 0.24 });
    }, 1150);
    return true;
  }

  public stopFinalePulse(): void {
    if (this.pulseInterval) {
      clearInterval(this.pulseInterval);
      this.pulseInterval = null;
    }
  }

  /** 6. CHAMPION STING — warm restrained chord swell (~3.5s) */
  public playChampionSting(startOffsetSec = 0): void {
    this.unlock();
    scheduleChampionChord({ startOffsetSec, durationSec: 3.4, gainPeak: 0.11 });
  }
}

export const casterAudio = new CasterSoundboardEngine();
