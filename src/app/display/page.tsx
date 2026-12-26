'use client';

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Award, Maximize2, Minimize2, Radar, Radio, Trophy, Volume2, VolumeX, WifiOff } from 'lucide-react';
import { PhaseBadge } from '@/components/PhaseBadge';
import { SectorMapSvg } from '@/components/SectorMapSvg';
import { TacticalRadarMap, type RadarMarker } from '@/components/TacticalRadarMap';
import { AwardsCeremonyOverlay } from '@/components/AwardsCeremonyOverlay';
import { ReplayPlayer } from '@/components/ReplayPlayer';
import { ScreenEdgePulse } from '@/components/ScreenEdgePulse';
import { usePublicGameStream } from '@/hooks/useRealtimeGame';
import { usePlayerSensory } from '@/hooks/usePlayerSensory';
import { useServerClock } from '@/hooks/useServerClock';
import { unlockSensoryAudio } from '@/lib/player-sensory';
import { cn, formatCountdown, formatTimeIST } from '@/lib/cn';
import type { CeremonySlide, ReplayFullPayload } from '@/types/game';

/**
 * 16:9 Widescreen Public LED Ticker (`/display`).
 * Designed for 1920x1080 and 1280x720 auditorium projection (zero scrollbars,
 * legible from 30 feet). Displays strictly sanitized public collections —
 * zero private tokens, zero hunter->target edges.
 */
export default function DisplayPage() {
  const { gameState, sectors, geoZones, events, connected } = usePublicGameStream(25);
  const { nowMs, offsetMs } = useServerClock(gameState?.serverTimeMs);
  const isIntermission =
    gameState?.phase === 'PAUSED' && gameState?.pauseMode === 'INTERMISSION';
  const {
    prefs: stageSensory,
    updatePrefs: updateStageSensory,
    preRollRemainingMs,
  } = usePlayerSensory({
    gameState: isIntermission ? null : gameState, // Auto-mute automated stage SFX during Intermission!
    player: null,
    clockOffsetMs: offsetMs,
    stageMode: true,
  });
  const stageAudioOn = stageSensory.mode === 'SOUND_AND_HAPTICS' && !isIntermission;
  const [fullscreen, setFullscreen] = useState(false);
  const [revealBlips, setRevealBlips] = useState<
    Array<{
      ephemId: string;
      lat: number;
      lng: number;
      isRestricted: boolean;
      publicCode?: string;
    }>
  >([]);
  const [ceremonySlides, setCeremonySlides] = useState<CeremonySlide[]>([]);
  const [replayPayload, setReplayPayload] = useState<ReplayFullPayload | null>(null);

  const ceremonyActive = Boolean(gameState?.displayAwardsCarouselActive);
  const replayActive = Boolean(gameState?.displayReplayActive);

  useEffect(() => {
    if (!replayActive) {
      setReplayPayload(null);
      return;
    }
    fetch('/api/display/replay', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { replay?: ReplayFullPayload } | null) => {
        if (d?.replay) setReplayPayload(d.replay);
      })
      .catch(() => undefined);
  }, [replayActive]);

  useEffect(() => {
    if (!ceremonyActive) {
      setCeremonySlides([]);
      return;
    }
    fetch('/api/display/awards', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { slides?: CeremonySlide[] } | null) => {
        if (d?.slides) setCeremonySlides(d.slides);
      })
      .catch(() => undefined);
  }, [ceremonyActive]);

  const activeReveal = gameState?.activeReveal;
  const revealRemainingMs = activeReveal ? Math.max(0, activeReveal.expiresAtMs - nowMs) : 0;
  const revealLive = Boolean(activeReveal && revealRemainingMs > 0);

  useEffect(() => {
    if (!revealLive || !activeReveal?.revealId) {
      setRevealBlips([]);
      return;
    }
    let cancelled = false;
    fetch('/api/display/reveal', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { points?: typeof revealBlips } | null) => {
        if (!cancelled && d?.points) setRevealBlips(d.points);
      })
      .catch(() => {
        if (!cancelled) setRevealBlips([]);
      });
    return () => {
      cancelled = true;
    };
  }, [revealLive, activeReveal?.revealId]);

  const revealMarkers: RadarMarker[] = revealBlips.map((b) => ({
    id: b.ephemId,
    lat: b.lat,
    lng: b.lng,
    radius: b.isRestricted ? 9 : 6,
    color: b.isRestricted ? '#EF4444' : '#F4F4F5',
    pulse: b.isRestricted,
    label: b.publicCode,
  }));

  // Screen Wake Lock so the auditorium laptop never dims mid-game
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const requestLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          wakeLock = await nav.wakeLock.request('screen');
        }
      } catch {
        // Gracefully ignore unsupported browsers
      }
    };
    void requestLock();
    return () => {
      void wakeLock?.release().catch(() => undefined);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().then(() => setFullscreen(true)).catch(() => undefined);
    } else {
      document.exitFullscreen?.().then(() => setFullscreen(false)).catch(() => undefined);
    }
  };

  const phase = gameState?.phase ?? 'LOBBY';
  const waveActive = gameState?.activeWave?.status === 'ACTIVE';
  const waveRemainingMs =
    waveActive && gameState?.activeWave?.endsAtMs
      ? Math.max(0, gameState.activeWave.endsAtMs - nowMs)
      : 0;
  const phaseRemainingMs = gameState?.phaseEndsAtMs
    ? Math.max(0, gameState.phaseEndsAtMs - nowMs)
    : null;

  const totalBase = Math.max(
    gameState?.totalCheckedIn ?? 0,
    gameState?.aliveCount ?? 0,
    1
  );

  if (isIntermission) {
    const inter = gameState?.intermissionState;
    const remMs = inter?.resumeAtMs ? Math.max(0, inter.resumeAtMs - nowMs) : null;
    return (
      <main
        className="relative flex h-screen w-screen flex-col items-center justify-between overflow-hidden bg-obsidian p-10 text-ink"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 42%, rgba(217, 119, 6, 0.16), rgba(9, 9, 11, 0.96) 62%)',
        }}
      >
        {/* Slow ambient concentric radar rings */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-[460px] w-[460px] rounded-full border border-amber-signal/15 motion-safe:animate-ping" style={{ animationDuration: '6s' }} />
          <div className="absolute h-[680px] w-[680px] rounded-full border border-amber-signal/10" />
        </div>

        <header className="relative z-10 flex w-full items-center justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.3em] text-amber-bright">
              BLACKOUT // PRAVAH 2027 • SKIT JAIPUR
            </p>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
              {inter?.venueLabel || 'GYANMANDIR AUDITORIUM'}
            </p>
          </div>
          <span className="border border-amber-signal/50 bg-amber-signal/10 px-4 py-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-amber-bright">
            STAGE AUDIO MUTED
          </span>
        </header>

        <section className="relative z-10 flex flex-col items-center text-center">
          <span className="border border-amber-signal bg-amber-signal/15 px-5 py-1.5 font-mono text-xs font-bold uppercase tracking-[0.24em] text-amber-bright">
            {inter?.actLabel || 'FIELD RATIONS // FOYER'}
          </span>
          <h1 className="mt-6 text-5xl font-bold tracking-[0.12em] text-ink lg:text-7xl">
            {inter?.title || 'SAFE HOUSE // INTERMISSION'}
          </h1>
          <p className="mt-8 font-mono text-xs uppercase tracking-[0.28em] text-muted">
            {remMs !== null && remMs > 0
              ? `ROUND ${inter?.nextRoundNumber ?? 2} DISPATCH IN`
              : 'STANDBY — NEXT DISPATCH'}
          </p>
          <p className="tabular mt-2 font-mono text-7xl font-bold tracking-wider text-amber-bright lg:text-9xl">
            {remMs !== null && remMs > 0 ? formatCountdown(remMs) : '--:--'}
          </p>
          <p className="mt-4 font-mono text-xs uppercase tracking-[0.2em] text-titanium">
            OPEN &ldquo;MY PASS&rdquo; ON /PLAY FOR FOOD &amp; JAMMING ENTRY
          </p>
        </section>

        <footer className="relative z-10 grid w-full max-w-5xl grid-cols-4 gap-4 border-t border-hairline pt-6 text-center">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">SURVIVORS ALIVE</p>
            <p className="tabular mt-1 font-mono text-3xl font-bold text-emerald-bright">{gameState?.aliveCount ?? 0}</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">SIGNAL LOST</p>
            <p className="tabular mt-1 font-mono text-3xl font-bold text-crimson-bright">{gameState?.totalEliminations ?? 0}</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">ROUND COMPLETE</p>
            <p className="tabular mt-1 font-mono text-3xl font-bold text-ink">R{inter?.completedRoundNumber ?? 1}</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">ROUND {inter?.nextRoundNumber ?? 2} LOOP</p>
            <p className={cn('mt-1 font-mono text-2xl font-bold uppercase', inter?.stagedLoopReady ? 'text-emerald-bright' : 'text-amber-bright')}>
              {inter?.stagedLoopReady ? 'STAGED' : 'PENDING'}
            </p>
          </div>
        </footer>
      </main>
    );
  }

  return (
    <main className="bg-tactical-grid flex h-screen w-screen flex-col overflow-hidden bg-obsidian text-ink">
      {/* Top Oversized Telemetry Strip */}
      <header className="flex shrink-0 items-center justify-between gap-6 border-b border-hairline bg-graphite px-6 py-3.5">
        <div className="flex items-center gap-5">
          <div>
            <h1 className="text-3xl font-bold tracking-[-0.04em] text-ink lg:text-4xl">
              BLACKOUT
            </h1>
            <p className="font-mono text-[10px] uppercase tracking-[0.26em] text-muted">
              PRAVAH 2027 • SKIT JAIPUR
            </p>
          </div>
          <div className="h-10 w-px bg-hairline-active" />
          <PhaseBadge phase={phase} waveActive={waveActive} size="lg" />
        </div>

        {/* Center Hero Counter */}
        <div className="flex items-center gap-8">
          <div className="text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
              OPERATIVES ALIVE
            </p>
            <p className="tabular font-mono text-4xl font-bold tracking-tight text-ink lg:text-5xl">
              {gameState?.aliveCount ?? 0}
              <span className="text-2xl font-medium text-muted">
                {' '}
                / {gameState?.totalCheckedIn ?? 0}
              </span>
            </p>
          </div>

          <div className="h-10 w-px bg-hairline-active" />

          <div className="min-w-[140px] text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
              {waveActive ? `WAVE ${gameState?.activeWave?.waveNumber} CLOCK` : 'ROUND CLOCK'}
            </p>
            <p
              className={cn(
                'tabular font-mono text-4xl font-bold tracking-wider lg:text-5xl',
                waveActive
                  ? 'text-amber-bright'
                  : phaseRemainingMs !== null && phaseRemainingMs < 120_000
                    ? 'text-crimson-bright animate-pulse'
                    : 'text-ink'
              )}
            >
              {waveActive
                ? formatCountdown(waveRemainingMs)
                : phaseRemainingMs !== null
                  ? formatCountdown(phaseRemainingMs)
                  : '--:--'}
            </p>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            title="Unmute Stage Audio on EITHER /display OR /admin/cast (Auto-Fire) — not both on the same PA mixer."
            onClick={() => {
              const next = {
                ...stageSensory,
                mode: stageAudioOn ? ('OFF' as const) : ('SOUND_AND_HAPTICS' as const),
                volumeProfile: 'NORMAL_75' as const,
              };
              if (!stageAudioOn) unlockSensoryAudio(next);
              updateStageSensory(next);
            }}
            className={cn(
              'inline-flex h-10 items-center gap-1.5 border px-3 font-mono text-[10px] font-bold uppercase tracking-wider',
              stageAudioOn
                ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                : 'border-hairline bg-carbon text-titanium hover:border-ink hover:text-ink'
            )}
          >
            {stageAudioOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {stageAudioOn ? 'STAGE AUDIO: LIVE' : 'STAGE AUDIO: MUTED'}
          </button>
          {!connected && (
            <span className="inline-flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-amber-bright">
              <WifiOff className="h-3.5 w-3.5" />
              SYNC
            </span>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label="Toggle fullscreen"
            className="flex h-10 w-10 items-center justify-center border border-hairline bg-carbon text-titanium hover:border-ink hover:text-ink"
          >
            {fullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {/* Live Blackout Wave Amber Wipe Ribbon */}
      <AnimatePresence>
        {waveActive && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="shrink-0 overflow-hidden border-b border-amber-signal bg-amber-signal text-obsidian"
          >
            <div className="flex items-center justify-between px-6 py-2 font-mono text-sm font-bold uppercase tracking-[0.18em]">
              <span className="flex items-center gap-2">
                <Radio className="h-4 w-4 animate-pulse" />
                {preRollRemainingMs > 0
                  ? `WAVE #${gameState?.activeWave?.waveNumber} IN ${(preRollRemainingMs / 1000).toFixed(1)}s — SYNCING HORNS`
                  : gameState?.activeWave?.requiresCheckpointScan === false
                    ? `WAVE #${gameState?.activeWave?.waveNumber} ACTIVE — TARGET SIGNALS LIVE (${formatCountdown(waveRemainingMs)})`
                    : `BLACKOUT WAVE #${gameState?.activeWave?.waveNumber} ACTIVE — SIGNALS LIVE & CHECKPOINT OPEN`}
              </span>
              <span className="tabular">
                {gameState?.activeWave?.requiresCheckpointScan === false
                  ? 'MANHUNT RADAR'
                  : `${gameState?.activeWave?.checkedInCount ?? 0} / ${gameState?.activeWave?.totalActiveAtStart ?? totalBase} CHECKED IN`}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Live Coordinator Announcement Bar */}
      {gameState?.announcement && (
        <div
          className={cn(
            'shrink-0 border-b px-6 py-2 text-center font-mono text-sm font-semibold uppercase tracking-[0.14em]',
            gameState.announcement.level === 'CRITICAL'
              ? 'border-crimson bg-crimson text-ink'
              : gameState.announcement.level === 'WARNING'
                ? 'border-amber-signal/60 bg-amber-signal/20 text-amber-bright'
                : 'border-hairline bg-carbon text-ink'
          )}
        >
          {gameState.announcement.text}
        </div>
      )}

      {/* Main Split Canvas: Left SVG Map + Right Feed & Leaderboard */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[1fr_380px] xl:grid-cols-[1fr_430px]">
        {/* Left: Oversized Campus Sector Schematic */}
        <div className="flex min-h-0 flex-col gap-3">
          <SectorMapSvg
            sectors={sectors}
            lastEventSectorId={gameState?.lastEventSectorId}
            lastEventAtMs={gameState?.lastEventAtMs}
            nowMs={nowMs}
            className="min-h-0 flex-1"
          />
          <div className="flex shrink-0 items-center justify-between border border-hairline bg-graphite px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            <span>
              ATTRIBUTION: {gameState?.attributionMode ?? 'ANONYMIZED'}
            </span>
            <span className="tabular text-titanium">
              {gameState?.totalEliminations ?? 0} VERIFIED ELIMINATIONS
            </span>
            <span>NO RUNNING • NO CONTACT</span>
          </div>
        </div>

        {/* Right Rail: Live Feed + Top Hunters */}
        <aside className="flex min-h-0 flex-col gap-4">
          {/* Live Sanitized Event Feed */}
          <section className="flex min-h-0 flex-1 flex-col border border-hairline bg-graphite">
            <div className="flex shrink-0 items-center justify-between border-b border-hairline px-4 py-2.5">
              <span className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-ink">
                <span className="h-2 w-2 animate-pulse rounded-full bg-crimson" />
                Live Feed
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                REAL-TIME
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden p-3">
              <div className="flex flex-col gap-2">
                {events.slice(0, 12).map((ev, idx) => (
                  <div
                    key={ev.id}
                    className={cn(
                      'animate-ticker-in border border-hairline bg-obsidian px-3 py-2.5',
                      idx === 0 && ev.type === 'ELIMINATION' && 'border-crimson/60',
                      idx === 0 &&
                        (ev.type === 'WAVE_START' || ev.type === 'COMPLIANCE_REMINDER') &&
                        'border-amber-signal/60'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-muted">
                      <span
                        className={cn(
                          ev.type === 'ELIMINATION' && 'text-crimson-bright',
                          (ev.type === 'WAVE_START' ||
                            ev.type === 'SECTOR_CHANGE' ||
                            ev.type === 'COMPLIANCE_REMINDER') &&
                            'text-amber-bright',
                          ev.type === 'GAME_OVER' && 'text-emerald-bright'
                        )}
                      >
                        {ev.type.replace('_', ' ')}
                      </span>
                      <span className="tabular">{formatTimeIST(ev.timestampMs)}</span>
                    </div>
                    <p className="mt-1 text-sm font-medium leading-snug text-ink">
                      {ev.message}
                    </p>
                  </div>
                ))}
                {events.length === 0 && (
                  <p className="py-10 text-center font-mono text-xs uppercase tracking-wider text-muted">
                    Awaiting first transmission...
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* Compact Top Hunters Leaderboard */}
          <section className="shrink-0 border border-hairline bg-graphite">
            <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
              <span className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-ink">
                <Award className="h-3.5 w-3.5 text-amber-bright" />
                Top Hunters
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                {gameState?.showLeaderboardNames ? 'NAMES LIVE' : 'CODED IDS'}
              </span>
            </div>

            <div className="divide-y divide-hairline">
              {(gameState?.leaderboard ?? []).slice(0, 5).map((entry) => (
                <div
                  key={`${entry.rank}-${entry.playerId}`}
                  className="flex items-center justify-between px-4 py-2 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="tabular font-mono text-xs font-semibold text-muted">
                      {String(entry.rank).padStart(2, '0')}
                    </span>
                    <span className="truncate font-semibold text-ink">
                      {entry.displayLabel}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 font-mono text-[9px] uppercase tracking-wider',
                        entry.status === 'ALIVE'
                          ? 'text-emerald-bright'
                          : 'text-muted'
                      )}
                    >
                      {entry.status === 'ALIVE' ? 'LIVE' : 'OUT'}
                    </span>
                  </div>
                  <span className="tabular font-mono text-base font-bold text-amber-bright">
                    {entry.tagsCount}
                  </span>
                </div>
              ))}
              {(!gameState?.leaderboard || gameState.leaderboard.length === 0) && (
                <p className="px-4 py-4 text-center font-mono text-[11px] uppercase tracking-wider text-muted">
                  Standings populate on first tag
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>

      {/* FINAL 1v1 SHOWDOWN Dramatic Overlay */}
      <AnimatePresence>
        {(phase === 'FINALE_1V1' ||
          (phase === 'SHRINKING_ZONE' && gameState?.nextPulseAtMs && gameState.nextPulseAtMs > nowMs)) && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2 border border-crimson bg-obsidian/95 px-8 py-3 text-center"
          >
            <p className="tabular font-mono text-sm font-bold uppercase tracking-[0.24em] text-crimson-bright animate-pulse">
              {gameState?.nextPulseAtMs && gameState.nextPulseAtMs > nowMs
                ? `RAPID PULSE IN ${formatCountdown(gameState.nextPulseAtMs - nowMs)}`
                : 'FINAL 1v1 SHOWDOWN — CONVERGE ON MAIN GROUND HUB'}
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CINEMATIC GLOBAL REVEAL RADAR SWEEP OVERLAY */}
      <AnimatePresence>
        {revealLive && activeReveal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex flex-col bg-obsidian/95 p-6 backdrop-blur-sm"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-amber-signal pb-3">
              <div className="flex items-center gap-3 text-amber-bright">
                <Radar className="h-6 w-6 animate-pulse" />
                <div>
                  <p className="font-mono text-lg font-bold uppercase tracking-[0.24em]">
                    GLOBAL RADAR SWEEP
                  </p>
                  <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink/80">
                    {activeReveal.restrictedCount} RESTRICTED (RED ZONE) •{' '}
                    {activeReveal.safeZoneEliminatedCount ?? 0} ELIMINATED (SAFE ZONE)
                  </p>
                </div>
              </div>
              <span className="tabular font-mono text-5xl font-bold text-amber-bright">
                {(revealRemainingMs / 1000).toFixed(1)}s
              </span>
            </div>

            <div className="relative mt-4 min-h-0 flex-1">
              <TacticalRadarMap
                center={{
                  lat: gameState?.gpsPublicConfig?.campusCenter.lat ?? 26.82,
                  lng: gameState?.gpsPublicConfig?.campusCenter.lng ?? 75.86,
                }}
                zoom={gameState?.gpsPublicConfig?.campusCenter.defaultZoom ?? 17}
                zones={geoZones}
                sectors={sectors}
                markers={revealMarkers}
                safeZonePolicy={
                  gameState?.gpsPublicConfig?.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY'
                }
                interactive={false}
                className="h-full w-full"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* FULL-BLEED 60S CINEMATIC REPLAY */}
      {replayActive && replayPayload && (
        <ReplayPlayer
          payload={replayPayload}
          fullscreenLedMode
          autoStart
          defaultLoop
        />
      )}

      {/* STAGE AWARDS CEREMONY CAROUSEL */}
      <AwardsCeremonyOverlay active={ceremonyActive} slides={ceremonySlides} />

      {/* CHAMPION / TOP HUNTER Full-Screen Podium Overlay */}
      <AnimatePresence>
        {phase === 'ENDED' && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-obsidian/95 p-8 text-center backdrop-blur-sm"
          >
            <Trophy className="h-16 w-16 text-amber-bright" />
            <p className="mt-4 font-mono text-sm uppercase tracking-[0.34em] text-muted">
              BLACKOUT // PRAVAH 2027 • SKIT JAIPUR
            </p>
            <h2 className="mt-6 text-6xl font-bold tracking-[-0.04em] text-ink lg:text-8xl">
              {gameState?.winnerDisplayName || 'CHAMPION'}
            </h2>
            <p className="mt-3 font-mono text-base font-semibold uppercase tracking-[0.28em] text-emerald-bright">
              LAST OPERATIVE STANDING — CHAMPION
            </p>

            <div className="mt-10 grid min-w-[360px] grid-cols-2 gap-8 border-y border-hairline py-6">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">
                  TOP HUNTER
                </p>
                <p className="mt-2 text-2xl font-bold text-ink">
                  {gameState?.topHunterDisplayNames?.length
                    ? gameState.topHunterDisplayNames.join(' / ')
                    : '—'}
                </p>
                <p className="tabular mt-1 font-mono text-sm text-amber-bright">
                  {gameState?.topHunterTags ?? 0} VERIFIED TAGS
                </p>
              </div>
              <div className="border-l border-hairline pl-8">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">
                  TOTAL ELIMINATIONS
                </p>
                <p className="tabular mt-2 font-mono text-4xl font-bold text-ink">
                  {gameState?.totalEliminations ?? 0}
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <ScreenEdgePulse />
    </main>
  );
}
