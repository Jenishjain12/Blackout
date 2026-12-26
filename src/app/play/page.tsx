'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Crosshair,
  Flag,
  Loader2,
  MapPin,
  Navigation,
  PauseCircle,
  Radar,
  Radio,
  ScanLine,
  Shield,
  ShieldAlert,
  Smartphone,
  Sun,
  Trophy,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { PhaseBadge } from '@/components/PhaseBadge';
import { TargetCard } from '@/components/TargetCard';
import { EliminationDrawer } from '@/components/EliminationDrawer';
import { SectorMapSvg } from '@/components/SectorMapSvg';
import { ReportBadgeSheet } from '@/components/ReportBadgeSheet';
import { ComplianceWarningModal } from '@/components/ComplianceWarningModal';
import { TacticalRadarMap, type RadarMarker } from '@/components/TacticalRadarMap';
import { RestrictedLockOverlay } from '@/components/RestrictedLockOverlay';
import { StoryDossierModal } from '@/components/StoryDossierModal';
import { ScreenEdgePulse } from '@/components/ScreenEdgePulse';
import { SensoryControlSheet } from '@/components/SensoryControlSheet';
import { YellowZoneEscapeBanner } from '@/components/YellowZoneEscapeBanner';
import { LivenessRecoveryBanner } from '@/components/LivenessRecoveryBanner';
import { MyPassCard } from '@/components/MyPassCard';
import { PhotoTagCaptureModal } from '@/components/PhotoTagCaptureModal';
import {
  useAuthUser,
  useOnlineStatus,
  usePrivatePlayerStream,
  usePublicGameStream,
} from '@/hooks/useRealtimeGame';
import { usePlayerGps } from '@/hooks/usePlayerGps';
import { usePlayerSensory } from '@/hooks/usePlayerSensory';
import { useServerClock } from '@/hooks/useServerClock';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { bearingDegrees, cardinalDirection, haversineMeters } from '@/lib/geo-math';
import { cn, formatCountdown, formatTimeIST } from '@/lib/cn';
import { DISPUTE_WINDOW_MS } from '@/lib/constants';
import type {
  DisputeReason,
  PlayerDossierPayload,
  PlayerRestrictionInfo,
} from '@/types/game';

export default function PlayPage() {
  const router = useRouter();
  const online = useOnlineStatus();
  const { user, loading: authLoading } = useAuthUser();
  const { gameState, sectors, geoZones, events, connected } = usePublicGameStream(15);
  const { player, loading: playerLoading } = usePrivatePlayerStream(user?.uid);
  const { nowMs, offsetMs, syncErrorMs, resyncClock } = useServerClock(gameState?.serverTimeMs);
  const { prefs: sensoryPrefs, updatePrefs: updateSensoryPrefs, preRollRemainingMs } =
    usePlayerSensory({
      gameState,
      player,
      clockOffsetMs: offsetMs,
    });
  const [sensoryOpen, setSensoryOpen] = useState(false);

  const [hudView, setHudView] = useState<'TARGET' | 'RADAR' | 'PASS'>('TARGET');
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoCooldownUntilMs, setPhotoCooldownUntilMs] = useState(0);
  const isFfaPhotoMode = (gameState?.eliminationMode ?? 'PHOTO_TAG') === 'PHOTO_TAG';
  const [drawerMode, setDrawerMode] = useState<'TAG' | 'CHECKPOINT' | null>(null);
  const [safeZonesOpen, setSafeZonesOpen] = useState(false);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);
  const [strikeInfoOpen, setStrikeInfoOpen] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState<DisputeReason>('SAFE_ZONE');
  const [disputeNote, setDisputeNote] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);
  const [wakeLockOn, setWakeLockOn] = useState(false);
  const [localRestriction, setLocalRestriction] = useState<PlayerRestrictionInfo | null>(null);
  const [dossierOpen, setDossierOpen] = useState(false);
  const [dossierData, setDossierData] = useState<PlayerDossierPayload | null>(null);
  const [dossierBusy, setDossierBusy] = useState(false);

  const openMyDossier = async () => {
    setDossierBusy(true);
    try {
      const res = await apiFetch<{ ok: true; dossier: PlayerDossierPayload }>(
        '/api/play/dossier',
        { requireAuth: true }
      );
      setDossierData(res.dossier);
      setDossierOpen(true);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Dossier unlocks after elimination or game end.', 'err');
    } finally {
      setDossierBusy(false);
    }
  };
  const [targetLoc, setTargetLoc] = useState<{
    mode: string;
    lat?: number | null;
    lng?: number | null;
    accuracyMeters?: number | null;
    fuzzRadiusMeters?: number;
    updatedAtMs?: number | null;
    isOnHold?: boolean;
    publicCode?: string;
    displayName?: string;
  } | null>(null);
  const [revealPoints, setRevealPoints] = useState<
    Array<{
      ephemId: string;
      lat: number;
      lng: number;
      accuracyMeters: number;
      isRestricted: boolean;
      isSelf: boolean;
      isTarget: boolean;
      publicCode?: string;
    }>
  >([]);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  const showToast = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const waveActiveFlag = gameState?.activeWave?.status === 'ACTIVE';
  const waveEndingSoon =
    waveActiveFlag &&
    Boolean(gameState?.activeWave?.endsAtMs) &&
    gameState!.activeWave!.endsAtMs - nowMs <= 20_000 &&
    gameState!.activeWave!.endsAtMs - nowMs > 0;

  const handleRestrictionChange = useCallback(
    (isRestr: boolean, restr: PlayerRestrictionInfo | null) => {
      setLocalRestriction(isRestr ? restr : null);
    },
    []
  );

  const gps = usePlayerGps({
    enabled: Boolean(user && player && player.status === 'ALIVE'),
    gpsConfig: gameState?.gpsPublicConfig,
    waveEndingSoon,
    onRestrictionChange: handleRestrictionChange,
  });

  // Sync Wake Lock toggle
  useEffect(() => {
    if (!wakeLockOn) return;
    let wl: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    nav.wakeLock?.request('screen').then((lock) => {
      wl = lock;
    }).catch(() => undefined);
    return () => {
      void wl?.release().catch(() => undefined);
    };
  }, [wakeLockOn]);

  const gpsMode = gameState?.gpsPublicConfig?.hunterVisibilityMode ?? 'WAVE_ONLY_LIVE';
  const isWaveRadarLive =
    waveActiveFlag &&
    Boolean(gameState?.activeWave?.endsAtMs) &&
    nowMs >= (gameState?.activeWave?.startedAtMs ?? 0) &&
    nowMs <= (gameState?.activeWave?.endsAtMs ?? 0) + (gameState?.gpsPublicConfig?.waveEndLastPinGraceSeconds ?? 0) * 1000;
  const shouldPollTarget =
    gpsMode === 'ALWAYS_LIVE_TARGET' || (gpsMode === 'WAVE_ONLY_LIVE' && isWaveRadarLive);
  const refreshMs = Math.max(5, gameState?.gpsPublicConfig?.waveRadarRefreshSeconds ?? 10) * 1000;
  const prevWaveLiveRef = useRef<{ live: boolean }>({ live: false });

  // Instant client-side target wipe the millisecond the wave ends!
  useEffect(() => {
    if (gpsMode === 'WAVE_ONLY_LIVE') {
      if (prevWaveLiveRef.current.live && !isWaveRadarLive) {
        setTargetLoc(null);
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([40, 60, 40]);
        }
        showToast('SIGNAL LOST — Target vanished. Signals dark.', 'err');
      }
      prevWaveLiveRef.current.live = isWaveRadarLive;
      if (!isWaveRadarLive) {
        setTargetLoc(null);
      }
    }
  }, [gpsMode, isWaveRadarLive, showToast]);

  // Poll assigned target GPS strictly while allowed (0 polling during dark periods!)
  useEffect(() => {
    if (
      hudView !== 'RADAR' ||
      !shouldPollTarget ||
      !user ||
      !player ||
      player.status !== 'ALIVE' ||
      player.isRestricted
    ) {
      return;
    }
    let cancelled = false;
    const loadTarget = async () => {
      try {
        const res = await apiFetch<{
          ok: true;
          mode: string;
          target?: {
            lat?: number | null;
            lng?: number | null;
            accuracyMeters?: number | null;
            fuzzRadiusMeters?: number;
            updatedAtMs?: number | null;
            isOnHold?: boolean;
            publicCode?: string;
            displayName?: string;
          };
        }>('/api/play/target-location', { requireAuth: true });
        if (!cancelled) {
          if (res.mode === 'HIDDEN_DARK' || res.mode === 'HIDDEN_RESTRICTED') {
            setTargetLoc(null);
          } else {
            setTargetLoc(res.target ? { mode: res.mode, ...res.target } : { mode: res.mode });
          }
        }
      } catch {
        // ignore transient network errors
      }
    };
    void loadTarget();
    const id = setInterval(() => void loadTarget(), refreshMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [hudView, shouldPollTarget, refreshMs, user, player]);

  // Automatic Wave Reveal snapshot fetch & immediate wipe at 0.0s
  const activeReveal = gameState?.activeReveal;
  const revealRemainingMs = activeReveal ? Math.max(0, activeReveal.expiresAtMs - nowMs) : 0;
  const revealActive = Boolean(activeReveal && revealRemainingMs > 0);

  useEffect(() => {
    if (!revealActive || !activeReveal?.revealId || !user || !player) {
      setRevealPoints([]);
      return;
    }
    let cancelled = false;
    apiFetch<{ points: typeof revealPoints }>('/api/play/reveal', { requireAuth: true })
      .then((res) => {
        if (!cancelled) setRevealPoints(res.points);
      })
      .catch(() => {
        if (!cancelled) setRevealPoints([]);
      });
    return () => {
      cancelled = true;
    };
  }, [revealActive, activeReveal?.revealId, user, player]);

  const radarMarkers: RadarMarker[] = useMemo(() => {
    const out: RadarMarker[] = [];
    if (revealActive && revealPoints.length > 0) {
      for (const pt of revealPoints) {
        out.push({
          id: `rev-${pt.ephemId}`,
          lat: pt.lat,
          lng: pt.lng,
          radius: pt.isSelf || pt.isTarget ? 8 : 5,
          color: pt.isSelf
            ? '#10B981'
            : pt.isTarget
              ? '#EF4444'
              : pt.isRestricted
                ? '#DC2626'
                : '#A1A1AA',
          label: pt.isSelf
            ? 'YOU'
            : pt.isTarget
              ? 'HUNT'
              : pt.publicCode
                ? pt.publicCode
                : undefined,
          pulse: pt.isTarget || pt.isSelf,
        });
      }
      return out;
    }
    if (gps.lat !== null && gps.lng !== null) {
      out.push({
        id: 'self',
        lat: gps.lat,
        lng: gps.lng,
        color: '#10B981',
        radius: 8,
        accuracyMeters: gps.accuracyMeters ?? undefined,
        label: 'YOU',
        pulse: true,
      });
    }
    if (
      (targetLoc?.mode === 'LIVE_TARGET' || targetLoc?.mode === 'LIVE_TARGET_WAVE') &&
      !targetLoc.isOnHold &&
      targetLoc.lat !== null &&
      targetLoc.lat !== undefined &&
      targetLoc.lng !== null &&
      targetLoc.lng !== undefined &&
      (gpsMode !== 'WAVE_ONLY_LIVE' || isWaveRadarLive)
    ) {
      out.push({
        id: 'hunt-target',
        lat: targetLoc.lat,
        lng: targetLoc.lng,
        color: '#EF4444',
        radius: 9,
        fuzzRadiusMeters: targetLoc.fuzzRadiusMeters || undefined,
        label: `TARGET • ${targetLoc.publicCode || ''}`,
        pulse: true,
      });
    }
    return out;
  }, [revealActive, revealPoints, gps.lat, gps.lng, gps.accuracyMeters, targetLoc, gpsMode, isWaveRadarLive]);

  const targetDistBearing = useMemo(() => {
    if (
      gps.lat === null ||
      gps.lng === null ||
      !targetLoc?.lat ||
      !targetLoc?.lng ||
      targetLoc.isOnHold
    ) {
      return null;
    }
    const dist = Math.round(
      haversineMeters({ lat: gps.lat, lng: gps.lng }, { lat: targetLoc.lat, lng: targetLoc.lng })
    );
    const dir = cardinalDirection(
      bearingDegrees({ lat: gps.lat, lng: gps.lng }, { lat: targetLoc.lat, lng: targetLoc.lng })
    );
    return { dist, dir };
  }, [gps.lat, gps.lng, targetLoc]);

  const handleSelfSectorReport = async (sectorId: string) => {
    try {
      await apiFetch('/api/play/sector-checkin', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ sectorId }),
      });
      showToast('Sector check-in updated.');
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Could not update sector.', 'err');
    }
  };

  const handleFileDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disputeBusy) return;
    setDisputeBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>('/api/play/dispute', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ reason: disputeReason, note: disputeNote }),
      });
      setDisputeOpen(false);
      setDisputeNote('');
      showToast(res.message, 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Unable to submit dispute.', 'err');
    } finally {
      setDisputeBusy(false);
    }
  };

  if (authLoading || playerLoading) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-obsidian text-titanium">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span className="font-mono text-xs uppercase tracking-[0.2em]">
          Syncing Secure HUD...
        </span>
        <ScreenEdgePulse />
      <SensoryControlSheet
        open={sensoryOpen}
        onClose={() => setSensoryOpen(false)}
        prefs={sensoryPrefs}
        onUpdatePrefs={updateSensoryPrefs}
        syncErrorMs={syncErrorMs}
        onResyncClock={resyncClock}
      />
    </main>
    );
  }

  if (!user || !player) {
    return (
      <main className="bg-tactical-grid flex min-h-screen flex-col items-center justify-center bg-obsidian px-6 text-center">
        <h1 className="text-3xl font-bold tracking-tight text-ink">BLACKOUT</h1>
        <p className="mt-2 max-w-xs text-sm text-titanium">
          Claim your lanyard badge at the entry gate to view your private target dossier.
        </p>
        <button
          type="button"
          onClick={() => router.push('/')}
          className="touch-target mt-6 bg-crimson px-6 py-3 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink hover:bg-crimson-bright"
        >
          Go to Check-In Gate
        </button>
        <ScreenEdgePulse />
      <SensoryControlSheet
        open={sensoryOpen}
        onClose={() => setSensoryOpen(false)}
        prefs={sensoryPrefs}
        onUpdatePrefs={updateSensoryPrefs}
        syncErrorMs={syncErrorMs}
        onResyncClock={resyncClock}
      />
    </main>
    );
  }

  const phase = gameState?.phase ?? 'LOBBY';
  const waveActive = gameState?.activeWave?.status === 'ACTIVE';
  const waveRemainingMs =
    waveActive && gameState?.activeWave?.endsAtMs
      ? Math.max(0, gameState.activeWave.endsAtMs - nowMs)
      : 0;
  const phaseRemainingMs = gameState?.phaseEndsAtMs
    ? Math.max(0, gameState.phaseEndsAtMs - nowMs)
    : null;

  const activeClockMs = waveActive ? waveRemainingMs : phaseRemainingMs;
  const clockCritical = activeClockMs !== null && activeClockMs > 0 && activeClockMs < 120_000;

  const isZoneElim =
    player.recap?.eliminationReason === 'SAFE_ZONE_VIOLATION' ||
    player.recap?.eliminationReason === 'RED_ZONE_ELIMINATION' ||
    player.recap?.eliminationReason === 'YELLOW_ZONE_TIMEOUT';
  const isLivenessElim =
    player.recap?.eliminationReason === 'GPS_OFF_TIMEOUT' ||
    player.recap?.eliminationReason === 'OFFLINE_TIMEOUT' ||
    player.recap?.eliminationReason === 'APP_CLOSED_TIMEOUT';

  const canFileDispute =
    (player.status === 'ELIMINATED' ||
      (player.status === 'DISQUALIFIED' && (isZoneElim || isLivenessElim))) &&
    !player.activeDisputeId &&
    player.recap?.eliminatedAtMs &&
    nowMs - player.recap.eliminatedAtMs <= DISPUTE_WINDOW_MS;

  const exemptRemainingMs =
    player.safeZoneExemptUntilMs && player.safeZoneExemptUntilMs > nowMs
      ? player.safeZoneExemptUntilMs - nowMs
      : 0;

  const targetPingSectorId = player.target?.lastKnownPing?.sectorId ?? null;
  const badgeStrikes = player.badgeStrikes ?? 0;
  const reportCooldownSec =
    player.complianceReportCooldownUntilMs && player.complianceReportCooldownUntilMs > nowMs
      ? Math.ceil((player.complianceReportCooldownUntilMs - nowMs) / 1000)
      : 0;
  const reportDisabledReason = player.hasOpenComplianceReport
    ? 'Report Under Review'
    : reportCooldownSec > 0
      ? `Cooldown ${reportCooldownSec}s`
      : phase === 'PAUSED'
        ? 'Paused'
        : null;

  return (
    <main className="flex min-h-screen flex-col bg-obsidian pb-28 text-ink">
      {/* Compact Sticky Telemetry Top Bar */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-obsidian/95 px-3 py-2.5 backdrop-blur-sm sm:px-4">
        <div className="mx-auto flex w-full max-w-lg items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <PhaseBadge phase={phase} waveActive={waveActive} />
            {activeClockMs !== null && (
              <span
                className={cn(
                  'tabular font-mono text-sm font-bold tracking-wider',
                  clockCritical ? 'text-crimson-bright animate-pulse' : 'text-ink'
                )}
              >
                {formatCountdown(activeClockMs)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {badgeStrikes > 0 && player.status === 'ALIVE' && (
              <button
                type="button"
                onClick={() => setStrikeInfoOpen(true)}
                className="inline-flex items-center gap-1 border border-amber-signal bg-amber-signal/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright"
              >
                <ShieldAlert className="h-3 w-3" />
                STRIKE {badgeStrikes}/2
              </button>
            )}
            <span className="tabular font-mono text-[11px] font-semibold text-titanium">
              {gameState?.aliveCount ?? 0} ALIVE
            </span>
            <span className="h-3 w-px bg-hairline-active" />
            <span className="tabular border border-hairline bg-graphite px-2 py-0.5 font-mono text-[11px] font-bold text-ink">
              {String(player.tagsCount).padStart(2, '0')} TAGS
            </span>
            <button
              type="button"
              onClick={() => setSensoryOpen(true)}
              aria-label="Open Sound and Haptics settings"
              className={cn(
                'relative flex h-11 min-w-[44px] items-center justify-center gap-1 border px-2 font-mono text-[9px] font-bold uppercase tracking-wider',
                sensoryPrefs.mode === 'SOUND_AND_HAPTICS'
                  ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                  : sensoryPrefs.mode === 'HAPTICS_ONLY'
                    ? 'border-hairline-active bg-carbon text-ink'
                    : 'border-hairline bg-obsidian text-muted'
              )}
            >
              {sensoryPrefs.mode === 'SOUND_AND_HAPTICS' ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : sensoryPrefs.mode === 'HAPTICS_ONLY' ? (
                <Smartphone className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {sensoryPrefs.mode === 'SOUND_AND_HAPTICS'
                  ? 'AUDIO'
                  : sensoryPrefs.mode === 'HAPTICS_ONLY'
                    ? 'VIB'
                    : 'MUTE'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSafeZonesOpen(true)}
              aria-label="Open Safe Zones list"
              className="flex h-11 w-11 items-center justify-center border border-emerald-signal/40 bg-emerald-signal/10 text-emerald-bright hover:border-emerald-signal"
            >
              <Shield className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Network Drop Banner */}
      {(!online || !connected) && (
        <div className="border-b border-amber-signal/50 bg-amber-signal/15 px-4 py-1.5 text-center font-mono text-[10px] uppercase tracking-[0.16em] text-amber-bright">
          <WifiOff className="mr-1.5 inline h-3 w-3" />
          Reconnecting to live telemetry...
        </div>
      )}

      {/* Intermission Safe-House Ceasefire Banner (always accessible & links to MY PASS!) */}
      {phase === 'PAUSED' && gameState?.pauseMode === 'INTERMISSION' && (
        <div className="border-b-2 border-amber-signal bg-amber-signal/15 px-4 py-3 text-ink">
          <div className="mx-auto flex max-w-lg flex-col gap-2 text-center">
            <p className="font-mono text-xs font-bold uppercase tracking-[0.16em] text-amber-bright">
              INTERMISSION — CEASEFIRE ({gameState.intermissionState?.venueLabel || 'GYANMANDIR AUDITORIUM'})
            </p>
            <p className="text-[11px] text-titanium">
              All tags, Red/Safe Zones &amp; 5-min timers paused.
              {gameState.intermissionState?.resumeAtMs && gameState.intermissionState.resumeAtMs > nowMs
                ? ` Round ${gameState.intermissionState.nextRoundNumber} in ${formatCountdown(gameState.intermissionState.resumeAtMs - nowMs)}.`
                : ''}
            </p>
            <button
              type="button"
              onClick={() => setHudView('PASS')}
              className="touch-target mx-auto w-full max-w-xs bg-amber-signal px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-[0.16em] text-obsidian"
            >
              Open My Pass (Food &amp; Jamming)
            </button>
          </div>
        </div>
      )}

      {/* Concentric Yellow Warning Zone Escape Countdown (visible on TARGET & RADAR!) */}
      {player.status === 'ALIVE' && phase !== 'PAUSED' && player.yellowZoneState?.active && (
        <YellowZoneEscapeBanner yellowZone={player.yellowZoneState} nowMs={nowMs} />
      )}

      {/* Unified 5-Min Liveness Recovery Banners (GPS OFF / OFFLINE / Recovered) */}
      {player.status === 'ALIVE' && phase !== 'PAUSED' && (
        <LivenessRecoveryBanner
          gpsState={gps.state}
          gpsOffExpiresAtMs={gps.gpsOffExpiresAtMs ?? player.liveness?.gpsOffExpiresAtMs ?? null}
          isNetworkOffline={!online || gps.isNetworkOffline}
          offlineExpiresAtMs={gps.offlineExpiresAtMs}
          exemptUntilMs={player.liveness?.exemptUntilMs ?? null}
          recoveredToast={gps.recoveredToast}
          nowMs={nowMs}
          onRetryNow={gps.retryNow}
        />
      )}

      {/* Live Coordinator Announcement Banner */}
      {gameState?.announcement && (
        <div
          className={cn(
            'border-b px-4 py-2 text-center font-mono text-[11px] tracking-wide',
            gameState.announcement.level === 'CRITICAL'
              ? 'border-crimson/60 bg-crimson/20 text-ink'
              : gameState.announcement.level === 'WARNING'
                ? 'border-amber-signal/60 bg-amber-signal/15 text-amber-bright'
                : 'border-hairline bg-graphite text-titanium'
          )}
        >
          {gameState.announcement.text}
        </div>
      )}

      {/* Active Safe Zone Temp Exemption Strip */}
      {exemptRemainingMs > 0 && player.status === 'ALIVE' && (
        <div className="border-b border-amber-signal bg-amber-signal/20 px-4 py-1.5 text-center font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-amber-bright">
          TEMP EXEMPT — {formatCountdown(exemptRemainingMs)} LEFT (TAGGING DISABLED)
        </div>
      )}

      {/* Active Blackout Wave Strip */}
      {waveActive && player.status === 'ALIVE' && (
        <div
          className={cn(
            'border-b px-4 py-2.5',
            player.lastCheckInWaveNumber === gameState?.activeWave?.waveNumber
              ? 'border-emerald-signal/50 bg-emerald-signal/10'
              : 'border-amber-signal/60 bg-amber-signal/15'
          )}
        >
          <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {player.lastCheckInWaveNumber === gameState?.activeWave?.waveNumber ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-signal" />
              ) : (
                <Radio className="h-4 w-4 shrink-0 animate-pulse text-amber-bright" />
              )}
              <div>
                <p
                  className={cn(
                    'font-mono text-[11px] font-semibold uppercase tracking-[0.14em]',
                    player.lastCheckInWaveNumber === gameState?.activeWave?.waveNumber
                      ? 'text-emerald-bright'
                      : 'text-amber-bright'
                  )}
                >
                  {player.lastCheckInWaveNumber === gameState?.activeWave?.waveNumber
                    ? `WAVE ${gameState?.activeWave?.waveNumber} CHECKED IN — CONCEALED`
                    : `WAVE ${gameState?.activeWave?.waveNumber} — SCAN CHECKPOINT QR`}
                </p>
                {player.lastCheckInWaveNumber !== gameState?.activeWave?.waveNumber && (
                  <p className="text-[11px] text-ink/80">
                    Miss the deadline and your broad sector pings to your hunter.
                  </p>
                )}
              </div>
            </div>
            <span className="tabular font-mono text-sm font-bold text-ink">
              {formatCountdown(waveRemainingMs)}
            </span>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <div className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 px-4 pt-4">
        {/* Identity Micro Header */}
        <div className="flex items-center justify-between text-[11px]">
          <div className="font-mono uppercase tracking-[0.14em] text-muted">
            <span className="text-ink">{player.displayName}</span> •{' '}
            {player.publicCode || `BLK-${String(player.badgeNumber).padStart(3, '0')}`}
          </div>
          {player.isSelfPingExposed && player.status === 'ALIVE' && (
            <span className="inline-flex items-center gap-1 border border-crimson/60 bg-crimson/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-crimson-bright">
              <Radio className="h-3 w-3 animate-pulse" />
              PING EXPOSED
            </span>
          )}
        </div>

        {/* STATE D: ROUND ENDED */}
        {phase === 'ENDED' && (
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="border border-hairline bg-graphite p-5"
          >
            <div className="h-[2px] -mx-5 -mt-5 mb-5 bg-emerald-signal" />
            <div className="text-center">
              <Trophy className="mx-auto h-9 w-9 text-amber-bright" />
              <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
                BLACKOUT // PRAVAH 2027 CONCLUDED
              </p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight text-ink">
                {gameState?.winnerDisplayName || 'Final Standings'}
              </h2>
              <p className="mt-1 font-mono text-xs uppercase tracking-[0.18em] text-emerald-bright">
                CHAMPION
              </p>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3 border-y border-hairline py-4 text-center">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                  TOP HUNTER
                </p>
                <p className="mt-1 text-sm font-semibold text-ink">
                  {gameState?.topHunterDisplayNames?.length
                    ? gameState.topHunterDisplayNames.join(', ')
                    : '—'}
                </p>
                <p className="tabular font-mono text-[11px] text-amber-bright">
                  {gameState?.topHunterTags ?? 0} TAGS
                </p>
              </div>
              <div className="border-l border-hairline">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                  YOUR RESULT
                </p>
                <p className="tabular mt-1 text-sm font-semibold text-ink">
                  {player.tagsCount} TAGS
                </p>
                <p className="tabular font-mono text-[11px] text-titanium">
                  {player.recap?.survivalMinutes ?? 0} MIN SURVIVED
                </p>
              </div>
            </div>

            {/* Post-Game Full Lineage Reveal (only when Admin unlocks after ENDED) */}
            {gameState?.postGameRevealUnlocked && player.recap?.lineage && (
              <div className="mt-4 border border-hairline bg-obsidian p-4 text-xs">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-emerald-bright">
                  DECLASSIFIED HUNT LINEAGE
                </p>
                <div className="mt-2.5 flex flex-col gap-1.5 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-muted">WHO HUNTED YOU:</span>
                    <span className="text-ink">
                      {player.recap.lineage.hunterName || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">FINAL TARGET:</span>
                    <span className="text-ink">
                      {player.recap.lineage.targetName || '—'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={dossierBusy}
              onClick={() => void openMyDossier()}
              className="touch-target mt-4 flex w-full items-center justify-center gap-2 bg-crimson px-4 py-3 font-mono text-xs font-bold uppercase tracking-[0.18em] text-ink hover:bg-crimson-bright disabled:opacity-40"
            >
              {dossierBusy ? 'Loading Dossier...' : 'Download My Story Dossier'}
            </button>

            <Link
              href="/display"
              className="touch-target mt-2.5 flex w-full items-center justify-center border border-hairline-active bg-carbon font-mono text-xs uppercase tracking-[0.16em] text-ink hover:border-ink"
            >
              View Full Public Board
            </Link>
          </motion.section>
        )}

        {/* STATE A: LOBBY / HEAD_START */}
        {(phase === 'LOBBY' || phase === 'HEAD_START') && player.status !== 'ELIMINATED' && (
          <>
            {phase === 'HEAD_START' ? (
              <div className="border border-amber-signal/50 bg-amber-signal/10 p-4 text-center">
                <Clock className="mx-auto h-5 w-5 text-amber-bright" />
                <p className="mt-2 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-amber-bright">
                  Contracts Unlock in {formatCountdown(phaseRemainingMs ?? 0)}
                </p>
                <p className="mt-1 text-xs text-ink/80">
                  Spread to outdoor grounds now. Tags are locked until the scatter clock reaches 00:00.
                </p>
              </div>
            ) : (
              <div className="border border-emerald-signal/40 bg-emerald-signal/10 p-4 text-center">
                <CheckCircle2 className="mx-auto h-5 w-5 text-emerald-signal" />
                <p className="mt-2 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-emerald-bright">
                  Badge Verified & Ready
                </p>
                <p className="mt-1 text-xs text-ink/80">
                  Stay near the launch area for rules briefing. Your target dossier will appear automatically.
                </p>
              </div>
            )}

            {phase === 'HEAD_START' && (
              <>
                <TargetCard target={player.target} isHeadStart />
                <button
                  type="button"
                  onClick={() => setSensoryOpen(true)}
                  className="flex h-11 w-full items-center justify-center gap-2 border border-amber-signal/60 bg-amber-signal/10 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-amber-bright hover:bg-amber-signal/20"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Enable Sound / Haptics &amp; Sync Test
                </button>
              </>
            )}

            <SectorMapSvg
              sectors={sectors}
              highlightSectorId={player.currentSectorId}
              compact
              className="aspect-[5/3]"
            />
          </>
        )}

        {/* STATE B: ALIVE (OPEN_HUNT / SHRINKING_ZONE / FINALE_1V1 / PAUSED) */}
        {phase !== 'LOBBY' &&
          phase !== 'HEAD_START' &&
          phase !== 'ENDED' &&
          player.status === 'ALIVE' && (
            <>
              {/* Previous target eliminated notice (zero raw coords) */}
              {player.targetEliminatedNotice && (
                <div className="border border-amber-signal/60 bg-amber-signal/10 px-3.5 py-2 text-center font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-bright">
                  {player.targetEliminatedNotice}
                </div>
              )}

              {/* Active Blackout Wave Manhunt Banner (handles Pre-Roll vs Live!) */}
              {waveActiveFlag && preRollRemainingMs > 0 ? (
                <div className="border border-amber-signal bg-amber-signal/20 px-3.5 py-3 text-center">
                  <p className="tabular font-mono text-sm font-bold uppercase tracking-[0.18em] text-amber-bright animate-pulse">
                    WAVE #{gameState?.activeWave?.waveNumber} IN {(preRollRemainingMs / 1000).toFixed(1)}s
                  </p>
                  <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink">
                    BRACE — TARGET RADAR &amp; HORN SYNCING...
                  </p>
                </div>
              ) : waveActiveFlag ? (
                <div className="border border-crimson bg-crimson/15 px-3.5 py-2.5 text-center">
                  <p className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-crimson-bright">
                    BLACKOUT WAVE #{gameState?.activeWave?.waveNumber} LIVE — TARGET SIGNAL ACTIVE ({formatCountdown(waveRemainingMs)})
                  </p>
                  <p className="mt-1 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-bright">
                    YOUR LOCATION IS EXPOSED TO YOUR HUNTER. MOVE.
                  </p>
                  {hudView !== 'RADAR' && (
                    <button
                      type="button"
                      onClick={() => setHudView('RADAR')}
                      className="mt-2 border border-ink bg-ink px-4 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
                    >
                      Open Radar
                    </button>
                  )}
                </div>
              ) : null}

              {/* Dark Period Signal Status */}
              {!waveActiveFlag && gpsMode === 'WAVE_ONLY_LIVE' && hudView === 'RADAR' && (
                <div className="border border-hairline-active bg-graphite px-3.5 py-2 text-center font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-titanium">
                  {gameState?.nextWaveScheduledAtMs && gameState.nextWaveScheduledAtMs > nowMs
                    ? `SIGNALS DARK — NEXT WAVE IN ${formatCountdown(gameState.nextWaveScheduledAtMs - nowMs)}`
                    : 'SIGNALS DARK — TARGET HIDDEN UNTIL NEXT WAVE'}
                </div>
              )}

              {/* Live Global Reveal Countdown Ribbon */}
              {revealActive && (
                <div className="border border-amber-signal bg-amber-signal/20 px-3.5 py-2.5 text-center font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-amber-bright">
                  <Radar className="mr-1.5 inline h-3.5 w-3.5 animate-pulse" />
                  GLOBAL REVEAL — {(revealRemainingMs / 1000).toFixed(1)}s
                  {activeReveal?.restrictedCount
                    ? ` • ${activeReveal.restrictedCount} RESTRICTED IN RED ZONES`
                    : ''}
                </div>
              )}

              {/* Red Zone Warning Debounce Notice */}
              {gps.redZoneWarning && !player.isRestricted && (
                <div className="border border-crimson bg-crimson/15 px-3.5 py-2 text-center font-mono text-[10px] font-bold uppercase text-crimson-bright">
                  RED ZONE WARNING ({gps.redZoneWarning.hitCount}/{gps.redZoneWarning.hitsRequired}) — Walk ~
                  {gps.redZoneWarning.exitDistanceMeters}m {gps.redZoneWarning.exitCardinal} out of{' '}
                  {gps.redZoneWarning.zoneName}
                </div>
              )}

              {/* GPS Status + Wake Lock + TARGET / RADAR / MY PASS Segmented Switch */}
              <div className="flex items-center justify-between gap-2">
                <div className="grid flex-1 grid-cols-3 border border-hairline bg-graphite p-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em]">
                  <button
                    type="button"
                    onClick={() => setHudView('TARGET')}
                    className={cn(
                      'flex items-center justify-center gap-1 py-2 transition',
                      hudView === 'TARGET' ? 'bg-ink text-obsidian' : 'text-muted'
                    )}
                  >
                    <Crosshair className="h-3.5 w-3.5" />
                    Target
                  </button>
                  <button
                    type="button"
                    onClick={() => setHudView('RADAR')}
                    className={cn(
                      'flex items-center justify-center gap-1 py-2 transition',
                      hudView === 'RADAR' || revealActive ? 'bg-crimson text-ink' : 'text-muted'
                    )}
                  >
                    <Radar className="h-3.5 w-3.5" />
                    Radar
                  </button>
                  <button
                    type="button"
                    onClick={() => setHudView('PASS')}
                    className={cn(
                      'relative flex items-center justify-center gap-1 py-2 transition',
                      hudView === 'PASS' ? 'bg-amber-signal text-obsidian' : 'text-muted'
                    )}
                  >
                    My Pass
                    {(gameState?.passConfig?.passRedemptionOpen || gameState?.pauseMode === 'INTERMISSION') &&
                      hudView !== 'PASS' && (
                        <span className="h-2 w-2 rounded-full bg-amber-signal" />
                      )}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setWakeLockOn((v) => !v)}
                  aria-label="Toggle keep screen awake"
                  className={cn(
                    'flex h-9 items-center gap-1 border px-2.5 font-mono text-[9px] uppercase',
                    wakeLockOn
                      ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                      : 'border-hairline bg-graphite text-muted'
                  )}
                >
                  <Sun className="h-3 w-3" />
                  Awake
                </button>
              </div>

              <div className="flex items-center justify-between font-mono text-[10px]">
                <span
                  className={cn(
                    'uppercase tracking-wider',
                    gps.state === 'OK'
                      ? 'text-emerald-bright'
                      : gps.state === 'LOW_ACCURACY'
                        ? 'text-amber-bright'
                        : gps.state === 'PERMISSION_DENIED' || gps.state === 'INSECURE_CONTEXT'
                          ? 'text-crimson-bright'
                          : 'text-muted'
                  )}
                >
                  {gps.state === 'OK'
                    ? `GPS ±${gps.accuracyMeters}m`
                    : gps.state === 'LOW_ACCURACY'
                      ? `LOW ACCURACY ±${gps.accuracyMeters}m`
                      : gps.state === 'PERMISSION_DENIED'
                        ? 'GPS OFF — ALLOW LOCATION'
                        : gps.state === 'INSECURE_CONTEXT'
                          ? 'GPS REQUIRES HTTPS'
                          : 'GPS ACQUIRING...'}
                </span>
                {targetDistBearing && (
                  <span className="tabular text-crimson-bright">
                    <Navigation className="mr-1 inline h-3 w-3" />
                    {targetDistBearing.dist}m {targetDistBearing.dir}
                  </span>
                )}
              </div>

              {gps.errorHint && (
                <div className="border border-amber-signal/50 bg-amber-signal/10 p-2.5 text-[11px] text-amber-bright">
                  {gps.errorHint}
                </div>
              )}

              {phase === 'FINALE_1V1' && (
                <div className="border border-crimson/60 bg-crimson/10 px-3.5 py-2.5 text-center font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-crimson-bright">
                  Active open-boundary showdown — hiding behind structures or stalling outside the taped hub forfeits the match.
                </div>
              )}

              {hudView === 'PASS' ? (
                <MyPassCard
                  publicCode={player.publicCode || `BLK-${String(player.badgeNumber).padStart(3, '0')}`}
                  displayName={player.displayName}
                  branch={player.branch}
                  year={player.year}
                  pass={player.pass}
                  nowMs={nowMs}
                />
              ) : (hudView === 'RADAR' || revealActive) ? (
                <div className="flex flex-col gap-2">
                  {(player.hunterViewTargetHold || targetLoc?.isOnHold) && !revealActive && (
                    <div className="border border-amber-signal bg-amber-signal/15 px-3 py-2 text-center font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright">
                      TARGET ON HOLD — EVENT CONTROL
                    </div>
                  )}
                  <TacticalRadarMap
                    center={{
                      lat:
                        gps.lat ??
                        gameState?.gpsPublicConfig?.campusCenter.lat ??
                        26.82,
                      lng:
                        gps.lng ??
                        gameState?.gpsPublicConfig?.campusCenter.lng ??
                        75.86,
                    }}
                    zoom={gameState?.gpsPublicConfig?.campusCenter.defaultZoom ?? 17}
                    zones={geoZones}
                    sectors={sectors}
                    markers={radarMarkers}
                    safeZonePolicy={
                      gameState?.gpsPublicConfig?.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY'
                    }
                    className="h-[380px] w-full"
                  />
                  <div className="flex items-center justify-between font-mono text-[9px] uppercase text-muted">
                    <span>
                      {targetLoc?.mode === 'STALE'
                        ? 'TARGET GPS STALE'
                        : targetLoc?.updatedAtMs
                          ? `TARGET UPDATED ${Math.max(0, Math.round((nowMs - targetLoc.updatedAtMs) / 1000))}s AGO`
                          : targetLoc?.mode === 'SECTOR_PING_ONLY'
                            ? 'SECTOR PING MODE'
                            : 'HUNT RADAR ACTIVE'}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-emerald-bright">● YOU</span>
                      <span className="text-crimson-bright">● HUNT</span>
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  {isFfaPhotoMode ? (
                    <section className="border border-hairline bg-graphite p-5">
                      <div className="flex items-center justify-between border-b border-hairline pb-3">
                        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-crimson-bright">
                          FREE-FOR-ALL STATUS
                        </span>
                        <span className="border border-emerald-signal/50 bg-emerald-signal/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-emerald-bright">
                          {player.status}
                        </span>
                      </div>
                      <div className="mt-4 text-center">
                        <p className="tabular font-mono text-4xl font-black tracking-[0.16em] text-ink">
                          {player.publicCode || `BLK-${String(player.badgeNumber).padStart(3, '0')}`}
                        </p>
                        <p className="mt-1 font-mono text-[10px] uppercase tracking-wider text-muted">
                          Every alive operative is fair game • 3–10m photo-tag • Zero contact
                        </p>
                      </div>
                      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-hairline pt-3 text-center">
                        <div>
                          <p className="font-mono text-[9px] uppercase text-muted">ELIMINATIONS</p>
                          <p className="tabular font-mono text-2xl font-bold text-amber-bright">
                            {player.tagsCount}
                          </p>
                        </div>
                        <div className="border-l border-hairline">
                          <p className="font-mono text-[9px] uppercase text-muted">ALIVE LEFT</p>
                          <p className="tabular font-mono text-2xl font-bold text-emerald-bright">
                            {gameState?.aliveCount ?? 0}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-hairline pt-3 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setDrawerMode('CHECKPOINT')}
                          className="font-mono text-[10px] uppercase tracking-wider text-titanium underline hover:text-ink"
                        >
                          Scan Checkpoint QR
                        </button>
                        <button
                          type="button"
                          onClick={() => setReportSheetOpen(true)}
                          className="font-mono text-[10px] uppercase tracking-wider text-amber-bright underline"
                        >
                          Report Violation
                        </button>
                      </div>

                      {/* Live My Recent Captures strip */}
                      {player.myRecentPhotoTags && player.myRecentPhotoTags.length > 0 && (
                        <div className="mt-3 border-t border-hairline pt-3">
                          <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted">
                            My Recent Captures
                          </p>
                          <div className="flex flex-col gap-1">
                            {player.myRecentPhotoTags.slice(0, 4).map((c) => (
                              <div
                                key={c.id}
                                className="flex items-center justify-between bg-obsidian px-2.5 py-1.5 font-mono text-[10px]"
                              >
                                <span className="text-ink">
                                  {c.claimedPublicCode || 'FACE/OUTFIT'}
                                </span>
                                <span
                                  className={cn(
                                    'font-bold uppercase',
                                    c.status === 'APPROVED'
                                      ? 'text-emerald-bright'
                                      : c.status === 'PENDING' || c.status === 'ESCALATED'
                                        ? 'text-amber-bright'
                                        : 'text-muted'
                                  )}
                                >
                                  {c.status === 'APPROVED'
                                    ? 'APPROVED +1'
                                    : c.status === 'REJECTED'
                                      ? `REJECTED: ${c.rejectReasonLabel || ''}`
                                      : c.status}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </section>
                  ) : (
                    <>
                      {(player.hunterViewTargetHold || targetLoc?.isOnHold) && (
                        <div className="border border-amber-signal bg-amber-signal/15 px-3 py-2 text-center font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright">
                          TARGET ON HOLD — EVENT CONTROL
                        </div>
                      )}
                      <TargetCard
                        target={player.target}
                        onReportBadge={() => setReportSheetOpen(true)}
                        reportDisabledReason={reportDisabledReason}
                      />
                    </>
                  )}

                  {/* Compact Interactive Campus Sector Schematic */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                        Outdoor Sectors
                      </span>
                      <span className="flex items-center gap-1 font-mono text-[10px] text-titanium">
                        <MapPin className="h-3 w-3" />
                        {player.currentSectorName || 'Tap sector to check in'}
                      </span>
                    </div>
                    <SectorMapSvg
                      sectors={sectors}
                      highlightSectorId={player.currentSectorId}
                      pingSectorId={targetPingSectorId}
                      lastEventSectorId={gameState?.lastEventSectorId}
                      lastEventAtMs={gameState?.lastEventAtMs}
                      nowMs={nowMs}
                      compact
                      onSelectSector={(s) => void handleSelfSectorReport(s.id)}
                      className="aspect-[5/3]"
                    />
                    <p className="text-center font-mono text-[10px] uppercase tracking-wider text-muted">
                      Optional: Tap your current outdoor sector to self-report location
                    </p>
                  </div>
                </>
              )}
            </>
          )}

        {/* STATE C: ELIMINATED / DISQUALIFIED (Observer Mode) */}
        {(player.status === 'ELIMINATED' || player.status === 'DISQUALIFIED') &&
          phase !== 'ENDED' && (
            <div className="flex flex-col gap-4">
              <section className="border border-hairline bg-graphite p-5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-crimson-bright">
                    {isZoneElim
                      ? 'ELIMINATED — SAFE ZONE VIOLATION'
                      : player.status === 'DISQUALIFIED'
                        ? 'DISQUALIFIED'
                        : 'SIGNAL LOST'}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    OBSERVER MODE
                  </span>
                </div>
                {isZoneElim && player.recap?.eliminationZoneName && (
                  <div className="mt-2 border border-crimson/50 bg-crimson/10 px-3 py-2 font-mono text-[10px] text-ink">
                    ZONE: <strong>{player.recap.eliminationZoneName}</strong>
                    {player.recap.eliminationAccuracyMeters
                      ? ` • ACCURACY ±${Math.round(player.recap.eliminationAccuracyMeters)}m`
                      : ''}
                    {player.recap.eliminatedAtMs
                      ? ` • ${formatTimeIST(player.recap.eliminatedAtMs)}`
                      : ''}
                  </div>
                )}
                <p className="mt-2 text-sm text-titanium">
                  You&apos;re out of the active target loop — watch the finale unfold live below.
                </p>

                <div className="mt-4 grid grid-cols-3 gap-2 border-y border-hairline py-3 text-center">
                  <div>
                    <p className="font-mono text-[9px] uppercase tracking-wider text-muted">
                      SURVIVED
                    </p>
                    <p className="tabular mt-1 font-mono text-base font-bold text-ink">
                      {player.recap?.survivalMinutes ?? 0}m
                    </p>
                  </div>
                  <div className="border-x border-hairline">
                    <p className="font-mono text-[9px] uppercase tracking-wider text-muted">
                      TAGS
                    </p>
                    <p className="tabular mt-1 font-mono text-base font-bold text-ink">
                      {player.tagsCount}
                    </p>
                  </div>
                  <div>
                    <p className="font-mono text-[9px] uppercase tracking-wider text-muted">
                      WAVE
                    </p>
                    <p className="tabular mt-1 font-mono text-base font-bold text-ink">
                      {player.recap?.eliminationWaveNumber ?? '—'}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between text-xs">
                  <span className="text-muted">Eliminated by</span>
                  <span className="font-medium text-ink">
                    {player.recap?.eliminatedByRevealed && player.recap.eliminatedByName
                      ? player.recap.eliminatedByName
                      : 'Hidden until game end'}
                  </span>
                </div>

                {player.activeDisputeId ? (
                  <div className="mt-4 border border-amber-signal/50 bg-amber-signal/10 px-3 py-2 text-center font-mono text-[10px] uppercase tracking-wider text-amber-bright">
                    Dispute queued for Event Control — live match continues without pause.
                  </div>
                ) : (
                  canFileDispute && (
                    <button
                      type="button"
                      onClick={() => {
                        setDisputeReason(
                          isLivenessElim
                            ? 'CONNECTION_OR_GPS_DROP'
                            : isZoneElim
                              ? 'SAFE_ZONE_GPS_DRIFT'
                              : 'SAFE_ZONE'
                        );
                        setDisputeOpen(true);
                      }}
                      className="touch-target mt-4 flex w-full items-center justify-center gap-2 border border-amber-signal/50 bg-amber-signal/10 px-4 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-bright hover:bg-amber-signal/20"
                    >
                      <Flag className="h-3.5 w-3.5" />
                      {isLivenessElim
                        ? 'Appeal Connection / GPS Drop (5m Window)'
                        : isZoneElim
                          ? 'Appeal False GPS Drift (5m Window)'
                          : 'Flag Rule Dispute (5m Window)'}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={dossierBusy}
                  onClick={() => void openMyDossier()}
                  className="touch-target mt-4 flex w-full items-center justify-center gap-2 bg-ink px-4 py-3 font-mono text-xs font-bold uppercase tracking-[0.16em] text-obsidian hover:bg-titanium disabled:opacity-40"
                >
                  {dossierBusy ? 'Generating...' : 'Generate 9:16 Story Card'}
                </button>
              </section>

              <SectorMapSvg
                sectors={sectors}
                lastEventSectorId={gameState?.lastEventSectorId}
                lastEventAtMs={gameState?.lastEventAtMs}
                nowMs={nowMs}
                compact
                className="aspect-[5/3]"
              />

              {/* Live Public Feed */}
              <div className="border border-hairline bg-graphite p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-ink">
                    Live Feed
                  </span>
                  <Link
                    href="/display"
                    className="font-mono text-[10px] uppercase tracking-wider text-muted hover:text-ink"
                  >
                    Full Screen →
                  </Link>
                </div>
                <div className="space-y-2">
                  {events.slice(0, 8).map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-start justify-between gap-2 border-b border-hairline pb-2 text-xs last:border-none last:pb-0"
                    >
                      <span className="text-ink/90">{ev.message}</span>
                      <span className="tabular shrink-0 font-mono text-[10px] text-muted">
                        {formatTimeIST(ev.timestampMs)}
                      </span>
                    </div>
                  ))}
                  {events.length === 0 && (
                    <p className="text-xs text-muted">No events recorded yet.</p>
                  )}
                </div>
              </div>

              {/* Compact Top Hunters */}
              {gameState && (gameState.leaderboard?.length ?? 0) > 0 && (
                <div className="border border-hairline bg-graphite p-4">
                  <div className="mb-2 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-ink">
                    <Award className="h-3.5 w-3.5 text-amber-bright" />
                    Top Hunters
                  </div>
                  <div className="divide-y divide-hairline">
                    {(gameState.leaderboard ?? []).slice(0, 5).map((entry) => (
                      <div
                        key={`${entry.rank}-${entry.playerId}`}
                        className="flex items-center justify-between py-2 text-xs"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="tabular font-mono text-[10px] text-muted">
                            {String(entry.rank).padStart(2, '0')}
                          </span>
                          <span className="font-medium text-ink">{entry.displayLabel}</span>
                        </div>
                        <span className="tabular font-mono text-xs font-bold text-amber-bright">
                          {entry.tagsCount}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
      </div>

      {/* Sticky Bottom Thumb-Zone Actions (Active Players Only) */}
      {player.status === 'ALIVE' && phase !== 'ENDED' && phase !== 'LOBBY' && (
        <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-hairline bg-obsidian/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-sm">
          <div className="mx-auto grid w-full max-w-lg grid-cols-[1fr_auto] gap-2.5">
            <button
              type="button"
              disabled={
                phase === 'HEAD_START' ||
                phase === 'PAUSED' ||
                (isFfaPhotoMode && photoCooldownUntilMs > nowMs)
              }
              onClick={() => {
                if (isFfaPhotoMode) setPhotoModalOpen(true);
                else setDrawerMode('TAG');
              }}
              className="touch-target flex items-center justify-center gap-2 bg-crimson px-4 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink transition hover:bg-crimson-bright disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ScanLine className="h-4 w-4" />
              {isFfaPhotoMode
                ? photoCooldownUntilMs > nowMs
                  ? `Cooldown ${Math.ceil((photoCooldownUntilMs - nowMs) / 1000)}s`
                  : 'Capture Photo-Tag'
                : 'Eliminate Target'}
            </button>

            <button
              type="button"
              disabled={phase === 'PAUSED'}
              onClick={() => setDrawerMode('CHECKPOINT')}
              className={cn(
                'touch-target flex items-center justify-center gap-2 border px-4 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.14em] transition disabled:opacity-40',
                waveActive &&
                  player.lastCheckInWaveNumber !== gameState?.activeWave?.waveNumber
                  ? 'border-amber-signal bg-amber-signal text-obsidian animate-pulse-slow'
                  : 'border-hairline-active bg-graphite text-ink hover:border-ink'
              )}
            >
              <Radio className="h-4 w-4" />
              Check-In
            </button>
          </div>
        </div>
      )}

      {/* Observer Mode also gets direct access to digital MY PASS */}
      {(player.status === 'ELIMINATED' || player.status === 'DISQUALIFIED') && phase !== 'ENDED' && (
        <div className="mx-auto mt-4 w-full max-w-lg px-4">
          <MyPassCard
            publicCode={player.publicCode || `BLK-${String(player.badgeNumber).padStart(3, '0')}`}
            displayName={player.displayName}
            branch={player.branch}
            year={player.year}
            pass={player.pass}
            nowMs={nowMs}
          />
        </div>
      )}

      {/* Full-Screen Pause Overlay (EMERGENCY_PAUSE only — INTERMISSION keeps MY PASS interactive!) */}
      <AnimatePresence>
        {phase === 'PAUSED' && gameState?.pauseMode !== 'INTERMISSION' && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-obsidian/95 px-6 text-center backdrop-blur-sm"
          >
            <PauseCircle className="h-12 w-12 text-amber-bright" />
            <h2 className="mt-4 text-2xl font-bold tracking-tight text-ink">
              HOLD — ALL TAGS PAUSED
            </h2>
            <p className="mt-2 max-w-xs text-sm text-titanium">
              Coordinators have temporarily paused eliminations. Stay safe and await the resume announcement.
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Live Camera-Only Photo-Tag Capture Modal */}
      <PhotoTagCaptureModal
        open={photoModalOpen}
        onClose={() => setPhotoModalOpen(false)}
        gps={{ lat: gps.lat, lng: gps.lng, accuracyMeters: gps.accuracyMeters }}
        onSubmitted={(msg, cd) => {
          setPhotoCooldownUntilMs(Date.now() + cd * 1000);
          showToast(msg, 'ok');
        }}
      />

      {/* Scanner / Backup Code Drawer */}
      <EliminationDrawer
        open={drawerMode !== null}
        mode={drawerMode ?? 'TAG'}
        onClose={() => setDrawerMode(null)}
        sectors={sectors}
        currentSectorId={player.currentSectorId}
        requireWaveCode={Boolean(gameState?.activeWave?.requireRotatingCode)}
        codeLockoutUntilMs={player.codeLockoutUntilMs}
        nowMs={nowMs}
        onSuccess={(msg) => showToast(msg, 'ok')}
      />

      {/* Safe Zones Bottom Sheet */}
      <AnimatePresence>
        {safeZonesOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSafeZonesOpen(false)}
            className="fixed inset-0 z-50 flex items-end bg-black/75"
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="mx-auto w-full max-w-lg border-t border-hairline bg-graphite p-5 pb-8"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-emerald-bright">
                  <Shield className="h-4 w-4" />
                  <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                    Permanent Safe Zones
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSafeZonesOpen(false)}
                  className="p-1 text-titanium hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-2 text-xs text-amber-bright">
                No-Entry Safe Zones (Instant Elimination): Classrooms, labs, the Gyandan Resource Centre library, and washrooms are strictly OFF-LIMITS during active play. Having a verified GPS fix inside them triggers immediate elimination. For washroom or medical emergencies, ask a Marshal for a temporary 10-minute exemption first.
              </p>
              <ul className="mt-4 space-y-2 border-t border-hairline pt-3 text-xs text-ink">
                {(gameState?.safeZones ?? []).map((z, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 bg-emerald-signal" />
                    <span>{z}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 border-t border-hairline pt-3 text-[11px] leading-relaxed text-amber-bright">
                Both feet inside counts as safe; doorways & stairwells carry a 5m no-ambush buffer. Back QR placard must stay flat and unobstructed. No wall-pinning, human shields, spies, or trackers. Target&apos;s dead phone does not block a valid back QR scan.
              </div>
              <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted">
                Zero running • Zero contact • No props • Disputes never pause the game
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Dispute Filing Modal */}
      <AnimatePresence>
        {disputeOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          >
            <div className="w-full max-w-sm border border-hairline bg-graphite p-5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-amber-bright">
                  Flag Rule Dispute
                </span>
                <button
                  type="button"
                  onClick={() => setDisputeOpen(false)}
                  className="text-muted hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form onSubmit={handleFileDispute} className="mt-4 flex flex-col gap-3">
                <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  Reason
                </label>
                <select
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value as DisputeReason)}
                  className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
                >
                  <option value="SAFE_ZONE_GPS_DRIFT">False Safe Zone GPS Drift</option>
                  <option value="CONNECTION_OR_GPS_DROP">Connection / GPS Drop</option>
                  <option value="PHOTO_TAG_APPEAL">Photo-Tag Appeal</option>
                  <option value="SAFE_ZONE">Tagged inside Safe Zone</option>
                  <option value="PHYSICAL_CONTACT">Running / physical contact</option>
                  <option value="ACCIDENTAL_SCAN">Accidental / invalid scan</option>
                  <option value="OTHER">Other rule violation</option>
                </select>

                <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  Brief Note
                </label>
                <textarea
                  rows={3}
                  required
                  value={disputeNote}
                  onChange={(e) => setDisputeNote(e.target.value)}
                  placeholder="State exact location & what happened..."
                  className="border border-hairline-active bg-obsidian p-3 text-xs text-ink outline-none focus:border-amber-signal"
                />

                <button
                  type="submit"
                  disabled={disputeBusy || disputeNote.trim().length < 4}
                  className="touch-target mt-1 bg-amber-signal px-4 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
                >
                  {disputeBusy ? 'Submitting...' : 'Submit Dispute'}
                </button>
              </form>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confidential Badge Report Bottom Sheet */}
      <ReportBadgeSheet
        open={reportSheetOpen}
        onClose={() => setReportSheetOpen(false)}
        sectors={sectors}
        currentSectorId={player.currentSectorId}
        complianceSettings={gameState?.complianceSettings}
        onSuccess={(msg) => showToast(msg, 'ok')}
      />

      {/* Blocking Official Compliance Warning Modal */}
      <ComplianceWarningModal
        warning={player.activeWarning}
        onAcknowledged={() => showToast('Warning acknowledged. Keep your badge visible.', 'ok')}
      />

      {/* Full-Screen Red Zone Restriction Overlay */}
      {(player.isRestricted || localRestriction) &&
        player.status === 'ALIVE' &&
        (localRestriction ?? player.restriction) && (
          <RestrictedLockOverlay
            restriction={(localRestriction ?? player.restriction)!}
            onAppealSubmitted={(updated) => {
              setLocalRestriction(updated);
              showToast('Release request sent to Marshals.', 'ok');
            }}
          />
        )}

      {/* 9:16 Classified Dossier Story Card Modal */}
      <StoryDossierModal
        open={dossierOpen}
        dossier={dossierData}
        onClose={() => setDossierOpen(false)}
      />

      {/* Brief Strike Reminder Dialog */}
      <AnimatePresence>
        {strikeInfoOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setStrikeInfoOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm border border-amber-signal/60 bg-graphite p-5"
            >
              <div className="flex items-center justify-between text-amber-bright">
                <span className="font-mono text-xs font-semibold uppercase tracking-[0.16em]">
                  Active Compliance Record • Strike {badgeStrikes}/2
                </span>
                <button
                  type="button"
                  onClick={() => setStrikeInfoOpen(false)}
                  className="text-muted hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-ink">
                {player.activeWarning?.message ||
                  'Keep your A5 back QR placard flat and unobstructed on your outermost upper back (or backpack) at all times.'}
              </p>
              <p className="mt-3 text-[11px] text-muted">
                Strikes persist for the remainder of the round. A repeat confirmed violation may result in disqualification.
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Slide-Up Minimal Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className={cn(
              'fixed left-4 right-4 top-16 z-50 mx-auto max-w-md border px-4 py-3 text-xs font-medium',
              toast.kind === 'ok'
                ? 'border-emerald-signal bg-obsidian text-emerald-bright'
                : 'border-crimson bg-obsidian text-crimson-bright'
            )}
          >
            {toast.kind === 'err' && (
              <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
            )}
            {toast.text}
          </motion.div>
        )}
      </AnimatePresence>
      <ScreenEdgePulse />
      <SensoryControlSheet
        open={sensoryOpen}
        onClose={() => setSensoryOpen(false)}
        prefs={sensoryPrefs}
        onUpdatePrefs={updateSensoryPrefs}
        syncErrorMs={syncErrorMs}
        onResyncClock={resyncClock}
      />
    </main>
  );
}
