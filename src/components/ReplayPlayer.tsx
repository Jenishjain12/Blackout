'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Film,
  Grid,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ReplayRenderer } from '@/lib/replay-renderer';
import { buildReplayTimeline, realToPlaybackSec } from '@/lib/replay-timeline';
import { exportReplayVideo } from '@/lib/replay-exporter';
import { replayAudio } from '@/lib/replay-audio';
import { cn } from '@/lib/cn';
import type { ReplayCameraMode, ReplayFullPayload, ReplaySpeedMode } from '@/types/game';

interface ReplayPlayerProps {
  payload: ReplayFullPayload;
  fullscreenLedMode?: boolean;
  showExportControls?: boolean;
  autoStart?: boolean;
  defaultLoop?: boolean;
  onExportToast?: (text: string, kind?: 'ok' | 'err') => void;
}

export function ReplayPlayer({
  payload,
  fullscreenLedMode = false,
  showExportControls = false,
  autoStart = false,
  defaultLoop = false,
  onExportToast,
}: ReplayPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<ReplayRenderer | null>(null);
  const lastFiredEventIdxRef = useRef<number>(-1);
  const championChordPlayedRef = useRef(false);

  const [playing, setPlaying] = useState(autoStart);
  const [playSec, setPlaySec] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [speedMode, setSpeedMode] = useState<ReplaySpeedMode>('CINEMATIC_60S');
  const [cameraMode, setCameraMode] = useState<ReplayCameraMode>('AUTO_DIRECTOR');
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [useTiles, setUseTiles] = useState(true);
  const [audioOn, setAudioOn] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ frame: number; total: number } | null>(null);

  const timeline = useMemo(
    () =>
      buildReplayTimeline({
        realDurationSec: payload.meta.realDurationSec,
        phaseMarks: payload.meta.phaseMarks,
        events: payload.meta.events,
        mode: speedMode,
        targetPlaybackSec: 60,
      }),
    [payload, speedMode]
  );

  useEffect(() => {
    if (!rendererRef.current) rendererRef.current = new ReplayRenderer();
    rendererRef.current.resetCamera();
  }, [aspect, cameraMode, payload]);

  useEffect(() => {
    replayAudio.enabled = audioOn;
  }, [audioOn]);

  const drawAt = useCallback(
    (sec: number) => {
      const canvas = canvasRef.current;
      const renderer = rendererRef.current;
      if (!canvas || !renderer) return;
      const targetW = aspect === '9:16' ? 1080 : 1920;
      const targetH = aspect === '9:16' ? 1920 : 1080;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      renderer.renderFrame(ctx, payload, timeline, sec, {
        aspect,
        cameraMode,
        useMapTiles: useTiles,
      });
    },
    [aspect, cameraMode, payload, timeline, useTiles]
  );

  // Initial / pause redraw
  useEffect(() => {
    drawAt(playSec);
  }, [drawAt, playSec]);

  // 60fps playback loop
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let prevTs = performance.now();

    const tick = (ts: number) => {
      const dtSec = Math.min(0.1, (ts - prevTs) / 1000);
      prevTs = ts;

      setPlaySec((curr) => {
        const next = curr + dtSec * speed;
        if (next >= timeline.totalPlaybackSec) {
          if (defaultLoop) {
            lastFiredEventIdxRef.current = -1;
            championChordPlayedRef.current = false;
            return 0;
          }
          setPlaying(false);
          return timeline.totalPlaybackSec;
        }

        // Trigger procedural audio cues cleanly once per event
        if (audioOn) {
          if (
            timeline.mode === 'CINEMATIC_60S' &&
            next >= timeline.freezeStartPlaySec &&
            !championChordPlayedRef.current
          ) {
            championChordPlayedRef.current = true;
            replayAudio.playChampionChord();
          }
          const realNow = (next / timeline.totalPlaybackSec) * timeline.realDurationSec;
          payload.meta.events.forEach((ev, idx) => {
            if (idx <= lastFiredEventIdxRef.current) return;
            if (ev.offsetSec <= realNow) {
              lastFiredEventIdxRef.current = idx;
              if (ev.type === 'WAVE_START') replayAudio.playWaveSwell();
              else if (ev.type === 'TAG' || ev.type === 'SAFE_ZONE_OUT') {
                replayAudio.playEliminationTick();
              }
            }
          });
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, timeline, defaultLoop, audioOn, payload.meta.events]);

  const jumpNextElim = useCallback(() => {
    const currReal = (playSec / timeline.totalPlaybackSec) * timeline.realDurationSec;
    const nextEv = payload.meta.events.find(
      (ev) =>
        ev.offsetSec > currReal + 2 &&
        (ev.type === 'TAG' || ev.type === 'SAFE_ZONE_OUT' || ev.type === 'RED_ZONE_OUT')
    );
    if (!nextEv) return;
    setPlaySec(Math.max(0, realToPlaybackSec(timeline, nextEv.offsetSec) - 0.5));
  }, [playSec, timeline, payload.meta.events]);

  const handleRestart = useCallback(() => {
    lastFiredEventIdxRef.current = -1;
    championChordPlayedRef.current = false;
    rendererRef.current?.resetCamera();
    setPlaySec(0);
    setPlaying(true);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === ' ') {
        e.preventDefault();
        replayAudio.unlock();
        setPlaying((p) => !p);
      } else if (e.key === 'ArrowRight') {
        setPlaySec((s) => Math.min(timeline.totalPlaybackSec, s + 2));
      } else if (e.key === 'ArrowLeft') {
        setPlaySec((s) => Math.max(0, s - 2));
      } else if (e.key.toLowerCase() === 'n') {
        jumpNextElim();
      } else if (e.key.toLowerCase() === 'r') {
        handleRestart();
      } else if (e.key.toLowerCase() === 'f') {
        containerRef.current?.requestFullscreen?.().catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [timeline.totalPlaybackSec, jumpNextElim, handleRestart]);

  const runExport = async (exportAspect: '16:9' | '9:16') => {
    setPlaying(false);
    setExportProgress({ frame: 0, total: 1800 });
    const res = await exportReplayVideo({
      payload,
      aspect: exportAspect,
      cameraMode,
      speedMode,
      useMapTiles: useTiles,
      onProgress: (frame, total) => setExportProgress({ frame, total }),
    });
    setExportProgress(null);
    if (res.ok) {
      onExportToast?.(`Exported ${res.filename}!`, 'ok');
    } else {
      onExportToast?.(res.error, 'err');
    }
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex flex-col gap-3',
        fullscreenLedMode ? 'fixed inset-0 z-[65] bg-obsidian p-0' : ''
      )}
    >
      {/* Canvas Stage */}
      <div
        className={cn(
          'relative flex items-center justify-center overflow-hidden bg-obsidian',
          fullscreenLedMode ? 'h-full w-full' : 'border border-hairline'
        )}
      >
        <canvas
          ref={canvasRef}
          className={cn(
            'block bg-obsidian',
            fullscreenLedMode
              ? 'h-full w-full object-contain'
              : aspect === '9:16'
                ? 'max-h-[68vh] w-auto'
                : 'max-h-[64vh] w-full object-contain'
          )}
        />
        {fullscreenLedMode && !playing && playSec >= timeline.totalPlaybackSec - 0.5 && (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 border border-hairline-active bg-obsidian/90 px-4 py-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-titanium">
            Press Space to Replay
          </div>
        )}
      </div>

      {/* Interactive Controls (Hidden in pure LED mode) */}
      {!fullscreenLedMode && (
        <div className="flex flex-col gap-3 border border-hairline bg-graphite p-4">
          {/* Timeline Scrubber */}
          <div className="flex items-center gap-3">
            <span className="tabular w-12 font-mono text-[11px] text-ink">
              00:{String(Math.floor(playSec)).padStart(2, '0')}
            </span>
            <input
              type="range"
              min={0}
              max={timeline.totalPlaybackSec}
              step={0.1}
              value={playSec}
              onChange={(e) => setPlaySec(Number(e.target.value))}
              className="h-1.5 flex-1 cursor-pointer accent-red-600"
            />
            <span className="tabular w-12 text-right font-mono text-[11px] text-muted">
              01:00
            </span>
          </div>

          {/* Primary Transport + Modes */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  replayAudio.unlock();
                  setPlaying((p) => !p);
                }}
                className="touch-target inline-flex items-center gap-1.5 bg-crimson px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-ink hover:bg-crimson-bright"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {playing ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                className="touch-target border border-hairline-active bg-carbon px-2.5 text-titanium hover:text-ink"
                title="Restart (R)"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={jumpNextElim}
                className="touch-target inline-flex items-center gap-1 border border-hairline-active bg-carbon px-2.5 font-mono text-[10px] uppercase text-titanium hover:text-ink"
                title="Next elimination (N)"
              >
                <SkipForward className="h-3.5 w-3.5" />
                Next Tag
              </button>
              <button
                type="button"
                onClick={() => {
                  replayAudio.unlock();
                  setAudioOn((v) => !v);
                }}
                className={cn(
                  'touch-target border px-2.5',
                  audioOn
                    ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                    : 'border-hairline-active bg-carbon text-muted'
                )}
                title="Toggle procedural Web Audio"
              >
                {audioOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => containerRef.current?.requestFullscreen?.().catch(() => undefined)}
                className="touch-target border border-hairline-active bg-carbon px-2.5 text-titanium hover:text-ink"
                title="Fullscreen (F)"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase">
              {([0.5, 1, 2, 4] as const).map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => setSpeed(sp)}
                  className={cn(
                    'border px-2 py-1.5',
                    speed === sp ? 'border-ink bg-ink text-obsidian' : 'border-hairline text-muted'
                  )}
                >
                  {sp}×
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  setCameraMode((m) => (m === 'AUTO_DIRECTOR' ? 'LOCKED_CAMPUS' : 'AUTO_DIRECTOR'))
                }
                className="inline-flex items-center gap-1 border border-hairline-active bg-carbon px-2.5 py-1.5 text-titanium hover:text-ink"
              >
                <Camera className="h-3 w-3" />
                {cameraMode === 'AUTO_DIRECTOR' ? 'Auto Director' : 'Full Campus'}
              </button>
              <button
                type="button"
                onClick={() => setUseTiles((v) => !v)}
                className="inline-flex items-center gap-1 border border-hairline-active bg-carbon px-2.5 py-1.5 text-titanium hover:text-ink"
              >
                <Grid className="h-3 w-3" />
                {useTiles ? 'Dark Tiles' : 'Grid Only'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setSpeedMode((m) => (m === 'CINEMATIC_60S' ? 'LINEAR_60S' : 'CINEMATIC_60S'))
                }
                className="border border-hairline-active bg-carbon px-2.5 py-1.5 text-titanium hover:text-ink"
              >
                {speedMode === 'CINEMATIC_60S' ? 'Cinematic' : 'Linear'}
              </button>
              <button
                type="button"
                onClick={() => setAspect((a) => (a === '16:9' ? '9:16' : '16:9'))}
                className="border border-amber-signal/50 bg-amber-signal/10 px-2.5 py-1.5 text-amber-bright"
              >
                {aspect === '16:9' ? '16:9 Stage' : '9:16 Reel'}
              </button>
            </div>
          </div>

          {/* Export Video Controls */}
          {showExportControls && (
            <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
              {exportProgress ? (
                <div className="flex w-full items-center gap-3 font-mono text-xs text-amber-bright">
                  <span>
                    Encoding frame {exportProgress.frame} / {exportProgress.total} —{' '}
                    {Math.round((exportProgress.frame / exportProgress.total) * 100)}%
                  </span>
                  <div className="h-1.5 flex-1 bg-obsidian">
                    <div
                      className="h-full bg-amber-signal"
                      style={{
                        width: `${(exportProgress.frame / exportProgress.total) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void runExport('16:9')}
                    className="touch-target inline-flex items-center gap-1.5 border border-ink bg-ink px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
                  >
                    <Film className="h-3.5 w-3.5" />
                    Export 16:9 Video
                  </button>
                  <button
                    type="button"
                    onClick={() => void runExport('9:16')}
                    className="touch-target inline-flex items-center gap-1.5 border border-amber-signal bg-amber-signal/15 px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright"
                  >
                    <Film className="h-3.5 w-3.5" />
                    Export 9:16 Reel
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
