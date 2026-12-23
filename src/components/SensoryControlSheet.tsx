'use client';

import { useEffect, useState } from 'react';
import { Bell, Smartphone, Volume2, VolumeX, X } from 'lucide-react';
import { getAudioStatus, type AudioEngineStatus } from '@/lib/audio-core';
import {
  isHapticsSupported,
  triggerSensoryCue,
  unlockSensoryAudio,
} from '@/lib/player-sensory';
import { cn } from '@/lib/cn';
import type { SensoryMode, SensoryPreferences } from '@/lib/sensory-scheduler';

interface Props {
  open: boolean;
  onClose: () => void;
  prefs: SensoryPreferences;
  onUpdatePrefs: (next: SensoryPreferences) => void;
  syncErrorMs: number | null;
  onResyncClock: () => Promise<number>;
}

export function SensoryControlSheet({
  open,
  onClose,
  prefs,
  onUpdatePrefs,
  syncErrorMs,
  onResyncClock,
}: Props) {
  const [audioStatus, setAudioStatus] = useState<AudioEngineStatus>('UNINITIALIZED');
  const [hapticsOk, setHapticsOk] = useState(true);
  const [testReadout, setTestReadout] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAudioStatus(getAudioStatus());
    setHapticsOk(isHapticsSupported());
  }, [open]);

  if (!open) return null;

  const setMode = (mode: SensoryMode) => {
    const next = { ...prefs, mode };
    onUpdatePrefs(next);
    if (mode === 'SOUND_AND_HAPTICS') {
      const st = unlockSensoryAudio(next);
      setAudioStatus(st);
    }
  };

  const handleTestPulse = async () => {
    setTesting(true);
    const st = unlockSensoryAudio(prefs);
    setAudioStatus(st);
    await onResyncClock();
    triggerSensoryCue('TEST_PULSE', prefs);
    const errText = syncErrorMs !== null ? `±${syncErrorMs}ms` : 'SYNCED';
    if (!hapticsOk && prefs.mode === 'HAPTICS_ONLY') {
      setTestReadout(`HAPTICS UNSUPPORTED — VISUAL PULSE ACTIVE • ${errText}`);
    } else if (prefs.mode === 'SOUND_AND_HAPTICS') {
      setTestReadout(`CLOCK SYNC: ${errText} • AUDIO ${st}`);
    } else {
      setTestReadout(`CLOCK SYNC: ${errText} • ${prefs.mode}`);
    }
    setTesting(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-obsidian/80 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md border border-hairline-active bg-graphite text-ink"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[2px] w-full bg-amber-signal" />
        <div className="p-5">
          <div className="flex items-center justify-between border-b border-hairline pb-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-amber-bright" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.2em]">
                Sound, Haptics &amp; Pulse
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close sensory settings"
              className="flex h-11 w-11 items-center justify-center border border-hairline bg-carbon text-titanium hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 3-Mode Selector */}
          <div className="mt-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
              Alert Mode (Default: Stealth Haptics)
            </p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'OFF', label: 'Off', icon: VolumeX },
                  { id: 'HAPTICS_ONLY', label: 'Haptics', icon: Smartphone },
                  { id: 'SOUND_AND_HAPTICS', label: 'Sound+', icon: Volume2 },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const active = prefs.mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={cn(
                      'flex h-12 flex-col items-center justify-center gap-1 border font-mono text-[10px] font-bold uppercase tracking-wider',
                      active
                        ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                        : 'border-hairline bg-obsidian text-muted hover:text-titanium'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Volume Profile (only when Sound+ selected) */}
          {prefs.mode === 'SOUND_AND_HAPTICS' && (
            <div className="mt-4">
              <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Volume Profile
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onUpdatePrefs({ ...prefs, volumeProfile: 'EARBUD_35' })}
                  className={cn(
                    'h-11 border font-mono text-[10px] font-bold uppercase tracking-wider',
                    prefs.volumeProfile === 'EARBUD_35'
                      ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                      : 'border-hairline bg-obsidian text-muted'
                  )}
                >
                  Earbud Stealth (35%)
                </button>
                <button
                  type="button"
                  onClick={() => onUpdatePrefs({ ...prefs, volumeProfile: 'NORMAL_75' })}
                  className={cn(
                    'h-11 border font-mono text-[10px] font-bold uppercase tracking-wider',
                    prefs.volumeProfile === 'NORMAL_75'
                      ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                      : 'border-hairline bg-obsidian text-muted'
                  )}
                >
                  Field Audible (75%)
                </button>
              </div>
            </div>
          )}

          {/* Extra Toggles */}
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() =>
                onUpdatePrefs({
                  ...prefs,
                  countdownTicksEnabled: !prefs.countdownTicksEnabled,
                })
              }
              className="flex h-11 items-center justify-between border border-hairline bg-obsidian px-3 font-mono text-[10px] uppercase tracking-wider"
            >
              <span className="text-titanium">Final 10s Countdown Ticks</span>
              <span
                className={
                  prefs.countdownTicksEnabled ? 'font-bold text-emerald-bright' : 'text-muted'
                }
              >
                {prefs.countdownTicksEnabled ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdatePrefs({
                  ...prefs,
                  visualPulseEnabled: !prefs.visualPulseEnabled,
                })
              }
              className="flex h-11 items-center justify-between border border-hairline bg-obsidian px-3 font-mono text-[10px] uppercase tracking-wider"
            >
              <span className="text-titanium">Screen-Edge Visual Pulse</span>
              <span
                className={
                  prefs.visualPulseEnabled ? 'font-bold text-emerald-bright' : 'text-muted'
                }
              >
                {prefs.visualPulseEnabled ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          {/* Unlock & Test Pulse */}
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTestPulse()}
            className="mt-4 h-12 w-full bg-amber-signal font-mono text-xs font-bold uppercase tracking-[0.18em] text-obsidian hover:bg-amber-bright disabled:opacity-50"
          >
            {testing ? 'Syncing Clock...' : 'Test Pulse & Sync Clock'}
          </button>

          <p className="mt-2.5 text-center font-mono text-[10px] text-emerald-bright">
            {testReadout ||
              `AUDIO: ${audioStatus} • CLOCK: ${syncErrorMs !== null ? `±${syncErrorMs}ms` : 'SYNCING'}`}
          </p>

          {/* Honest iOS Safari note */}
          {!hapticsOk && (
            <p className="mt-3 border border-amber-signal/40 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] leading-relaxed text-amber-bright">
              iPhone Safari does not support web vibration. Keep silent switch off for audio cues (earbud recommended) or watch the screen-edge pulses.
            </p>
          )}

          <p className="mt-3 font-mono text-[10px] text-muted">
            Keep screen awake during active waves so countdown ticks fire on time. Stored locally as UI prefs only — zero tokens or GPS data.
          </p>
        </div>
      </div>
    </div>
  );
}
