import {
  scheduleChampionChord,
  scheduleDescendingDrop,
  scheduleSubSwell,
  unlockAudio,
} from '@/lib/audio-core';

// ==============================================================================
// BLACKOUT // PROCEDURAL WEB AUDIO REPLAY SYNTHESIZER
// Thin wrapper over shared `audio-core.ts` — zero external MP3/WAV files!
// ==============================================================================

class ReplayAudioEngine {
  public enabled = false;

  public unlock(): void {
    unlockAudio();
  }

  public playWaveSwell(): void {
    if (!this.enabled) return;
    scheduleSubSwell({ durationSec: 1.2, startFreq: 62, peakFreq: 118, gainPeak: 0.14 });
  }

  public playEliminationTick(): void {
    if (!this.enabled) return;
    scheduleDescendingDrop({
      durationSec: 0.24,
      startFreq: 180,
      endFreq: 48,
      type: 'triangle',
      gainPeak: 0.16,
    });
  }

  public playChampionChord(): void {
    if (!this.enabled) return;
    scheduleChampionChord({
      durationSec: 2.6,
      gainPeak: 0.055,
      freqs: [130.81, 196.0, 261.63, 329.63],
    });
  }
}

export const replayAudio = new ReplayAudioEngine();
