'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Award,
  Check,
  Eye,
  EyeOff,
  Flame,
  Loader2,
  Lock,
  LogOut,
  Megaphone,
  Mic,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { PhaseBadge } from '@/components/PhaseBadge';
import { useAuthUser } from '@/hooks/useRealtimeGame';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { casterAudio } from '@/lib/caster-audio';
import {
  PREAPPROVED_SAFE_BANNERS,
  sanitizeCasterBroadcast,
} from '@/lib/caster-sanitizer';
import { cn, formatCountdown } from '@/lib/cn';
import type {
  AnnouncementLevel,
  CastFeedPayload,
  CasterCueCard,
  CasterCueUrgency,
} from '@/types/game';

const URGENCY_STYLES: Record<CasterCueUrgency, string> = {
  CRITICAL: 'border-crimson bg-crimson/10',
  HIGH: 'border-amber-signal/80 bg-amber-signal/10',
  MEDIUM: 'border-hairline-active bg-carbon',
  LOW: 'border-hairline bg-graphite',
};

const URGENCY_BADGE: Record<CasterCueUrgency, string> = {
  CRITICAL: 'bg-crimson text-ink',
  HIGH: 'bg-amber-signal text-obsidian',
  MEDIUM: 'border border-hairline-active text-titanium',
  LOW: 'border border-hairline text-muted',
};

export default function CasterViewPage() {
  const { user, loading: authLoading } = useAuthUser();

  const [authState, setAuthState] = useState<'CHECKING' | 'LOCKED' | 'READY'>('CHECKING');
  const [authRole, setAuthRole] = useState<'CASTER' | 'ADMIN' | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);

  const [feed, setFeed] = useState<CastFeedPayload | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pollError, setPollError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  // Audio PA Soundboard state
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.75);
  const [pulseOn, setPulseOn] = useState(false);
  const [autoFire, setAutoFire] = useState(false); // strictly OFF by default!

  // Track transitions for Auto-Fire audio cues
  const prevWaveStatusRef = useRef<string | null>(null);
  const prevElim5mRef = useRef<number | null>(null);

  // Quick Safe Announcement state
  const [announceText, setAnnounceText] = useState('');
  const [announceLevel, setAnnounceLevel] = useState<AnnouncementLevel>('INFO');
  const [announceBusy, setAnnounceBusy] = useState(false);

  // Ceremony Mode state
  const [slideIdx, setSlideIdx] = useState(0);
  const [revealedSlides, setRevealedSlides] = useState<Set<string>>(new Set());

  const showToast = useCallback((text: string, kind: 'ok' | 'err') => {
    setToast({ text, kind });
    setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 3500);
  }, []);

  // Tick local clock synchronized to serverNowMs
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now() + clockOffsetMs), 500);
    return () => clearInterval(id);
  }, [clockOffsetMs]);

  // Clean up heartbeat loop on unmount
  useEffect(() => {
    return () => {
      casterAudio.stopFinalePulse();
    };
  }, []);

  // Check Caster cookie or Admin Bearer session
  const checkAuth = useCallback(async () => {
    try {
      const res = await apiFetch<{
        authenticated: boolean;
        role: 'CASTER' | 'ADMIN' | null;
      }>('/api/cast/auth', {
        requireAuth: Boolean(user && !user.isAnonymous),
      });
      if (res.authenticated && res.role) {
        setAuthRole(res.role);
        setAuthState('READY');
      } else {
        setAuthRole(null);
        setAuthState('LOCKED');
      }
    } catch {
      setAuthState('LOCKED');
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading) {
      void checkAuth();
    }
  }, [authLoading, checkAuth]);

  // Poll sanitized Caster feed every 10s (matches cast_state/current cache!)
  const fetchFeed = useCallback(async () => {
    try {
      const next = await apiFetch<CastFeedPayload>('/api/cast/feed', {
        requireAuth: authRole === 'ADMIN',
      });
      setClockOffsetMs(next.serverNowMs - Date.now());
      setFeed(next);
      setPollError(null);

      // Optional Auto-Fire SFX (strictly OFF by default, honors wave.startedAtMs pre-roll!)
      if (autoFire && audioUnlocked && !muted) {
        const currWave = next.activeWave?.status ?? 'NONE';
        if (prevWaveStatusRef.current !== null && prevWaveStatusRef.current !== currWave) {
          if (currWave === 'ACTIVE') {
            const startDelaySec =
              next.activeWave?.startedAtMs && next.activeWave.startedAtMs > next.serverNowMs
                ? (next.activeWave.startedAtMs - next.serverNowMs) / 1000
                : 0;
            casterAudio.playWaveHorn(startDelaySec);
          }
          if (prevWaveStatusRef.current === 'ACTIVE' && currWave !== 'ACTIVE') {
            casterAudio.playSignalDark();
          }
        }
        if (
          prevElim5mRef.current !== null &&
          next.eliminationsLast5Min > prevElim5mRef.current
        ) {
          casterAudio.playElimination();
        }
      }
      prevWaveStatusRef.current = next.activeWave?.status ?? 'NONE';
      prevElim5mRef.current = next.eliminationsLast5Min;
    } catch (e) {
      const err = e as ApiFetchError;
      if (err.status === 401) {
        setAuthState('LOCKED');
        setFeed(null);
      } else {
        setPollError(err.message || 'Feed unreachable.');
      }
    }
  }, [authRole, autoFire, audioUnlocked, muted]);

  useEffect(() => {
    if (authState !== 'READY') return;
    const pollIfVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void fetchFeed();
    };
    pollIfVisible();
    const id = setInterval(pollIfVisible, 10_000);
    document.addEventListener('visibilitychange', pollIfVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', pollIfVisible);
    };
  }, [authState, fetchFeed]);

  const handlePinSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (pinInput.trim().length < 4) return;
    setPinBusy(true);
    setPinError(null);
    try {
      await apiFetch('/api/cast/auth', {
        method: 'POST',
        body: JSON.stringify({ pin: pinInput.trim() }),
      });
      setPinInput('');
      setAuthRole('CASTER');
      setAuthState('READY');
    } catch (err) {
      const apiErr = err as ApiFetchError;
      setPinError(apiErr.message || 'Invalid Caster PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleLogout = async () => {
    casterAudio.stopFinalePulse();
    setPulseOn(false);
    await apiFetch('/api/cast/logout', { method: 'POST' }).catch(() => undefined);
    setFeed(null);
    setAuthRole(null);
    setAuthState('LOCKED');
  };

  const handleUnlockAudio = () => {
    casterAudio.unlock();
    casterAudio.setVolume(volume);
    casterAudio.setMuted(muted);
    setAudioUnlocked(true);
    showToast('PA Audio unlocked — limiter active.', 'ok');
  };

  const handleCueAction = async (
    cue: CasterCueCard,
    action: 'SPOKEN' | 'DISMISSED' | 'PUSH_BANNER'
  ) => {
    setActionBusy(`${cue.id}:${action}`);
    try {
      const res = await apiFetch<{
        ok: true;
        remainingCues: CasterCueCard[];
        spokenHistory: CasterCueCard[];
      }>('/api/cast/cue-action', {
        method: 'POST',
        requireAuth: authRole === 'ADMIN',
        body: JSON.stringify({ cueId: cue.id, action }),
      });
      setFeed((prev) =>
        prev
          ? {
              ...prev,
              cues: res.remainingCues,
              spokenHistory: res.spokenHistory,
            }
          : prev
      );
      showToast(
        action === 'PUSH_BANNER'
          ? 'Safe banner pushed to /display!'
          : action === 'SPOKEN'
            ? 'Marked spoken (cooldown active).'
            : 'Cue dismissed.',
        'ok'
      );
    } catch (e) {
      const err = e as ApiFetchError;
      showToast(err.message || 'Action failed.', 'err');
    } finally {
      setActionBusy(null);
    }
  };

  const liveSanitize = useMemo(() => {
    if (!announceText.trim()) return null;
    return sanitizeCasterBroadcast(announceText, feed?.phase ?? 'OPEN_HUNT');
  }, [announceText, feed?.phase]);

  const sendAnnouncement = async (textOverride?: string) => {
    const raw = (textOverride ?? announceText).trim();
    if (!raw) return;
    setAnnounceBusy(true);
    try {
      await apiFetch('/api/cast/announce', {
        method: 'POST',
        requireAuth: authRole === 'ADMIN',
        body: JSON.stringify({ text: raw, level: announceLevel }),
      });
      if (!textOverride) setAnnounceText('');
      showToast('Broadcast pushed to /display.', 'ok');
    } catch (e) {
      const err = e as ApiFetchError;
      showToast(err.message || 'Announcement blocked.', 'err');
    } finally {
      setAnnounceBusy(false);
    }
  };

  const handleWaveControl = async (action: 'LAUNCH_WAVE' | 'END_WAVE') => {
    setActionBusy(`wave:${action}`);
    try {
      await apiFetch('/api/cast/wave-control', {
        method: 'POST',
        requireAuth: authRole === 'ADMIN',
        body: JSON.stringify({ action, durationSeconds: 180, requiresCheckpointScan: false }),
      });
      showToast(
        action === 'LAUNCH_WAVE' ? 'Manhunt Wave launched (3 min)!' : 'Wave ended — signals dark.',
        'ok'
      );
      void fetchFeed();
    } catch (e) {
      const err = e as ApiFetchError;
      showToast(err.message || 'Wave command failed.', 'err');
    } finally {
      setActionBusy(null);
    }
  };

  // ===================== LOCKED PIN GATE =====================
  if (authState === 'CHECKING' || authLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian text-ink">
        <Loader2 className="h-6 w-6 animate-spin text-muted" />
      </main>
    );
  }

  if (authState === 'LOCKED') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-obsidian px-4 text-ink">
        <div className="w-full max-w-sm border border-hairline bg-graphite">
          <div className="h-[2px] w-full bg-amber-signal" />
          <div className="p-6">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-amber-bright">
                <Mic className="h-4 w-4" />
                CASTER BOOTH
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                SPOILER-SAFE
              </span>
            </div>

            <h1 className="mt-4 font-sans text-2xl font-bold tracking-tight">
              BLACKOUT // ON AIR
            </h1>
            <p className="mt-1 text-xs text-titanium">
              Enter the least-privilege MC PIN. Exact GPS coordinates, target links, and Admin controls are never sent to this screen.
            </p>

            {pinError && (
              <div className="mt-4 flex items-center gap-2 border border-crimson/60 bg-crimson/10 px-3 py-2.5 font-mono text-[11px] text-crimson-bright">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{pinError}</span>
              </div>
            )}

            <form onSubmit={handlePinSubmit} className="mt-5 flex flex-col gap-3">
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                placeholder="CASTER PIN"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="h-14 w-full border border-hairline-active bg-obsidian px-4 text-center font-mono text-2xl font-bold tracking-[0.4em] text-ink placeholder:text-sm placeholder:tracking-[0.2em] placeholder:text-muted focus:border-amber-signal focus:outline-none"
              />

              {/* One-hand keypad */}
              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'DEL'].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      if (k === 'CLR') setPinInput('');
                      else if (k === 'DEL') setPinInput((p) => p.slice(0, -1));
                      else if (pinInput.length < 16) setPinInput((p) => p + k);
                    }}
                    className="h-12 border border-hairline bg-carbon font-mono text-sm font-semibold text-ink hover:border-hairline-active active:bg-obsidian"
                  >
                    {k}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={pinBusy || pinInput.trim().length < 4}
                className="mt-2 flex h-12 items-center justify-center gap-2 bg-amber-signal font-mono text-xs font-bold uppercase tracking-[0.18em] text-obsidian hover:bg-amber-bright disabled:opacity-40"
              >
                {pinBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Lock className="h-4 w-4" />
                )}
                Unlock Broadcast View
              </button>
            </form>

            <div className="mt-5 flex items-center justify-between border-t border-hairline pt-4 font-mono text-[10px] text-muted">
              <Link href="/display" className="hover:text-ink">
                /display LED
              </Link>
              <Link href="/admin" className="hover:text-ink">
                Admin Login →
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  // ===================== AUTHENTICATED BROADCAST COCKPIT =====================
  const waveActive = Boolean(
    feed?.activeWave?.status === 'ACTIVE' && nowMs <= feed.activeWave.endsAtMs
  );
  const waveCountdownMs = waveActive && feed?.activeWave
    ? Math.max(0, feed.activeWave.endsAtMs - nowMs)
    : feed?.nextWaveScheduledAtMs
      ? Math.max(0, feed.nextWaveScheduledAtMs - nowMs)
      : 0;

  const prox = feed?.proximitySummary;
  const proxPct =
    prox?.suppressedReason !== 'NONE' || !prox?.closestBand
      ? 0
      : prox.closestBand === '<15m'
        ? 95
        : prox.closestBand === '15-30m'
          ? 65
          : 35;

  const slides = feed?.ceremonySlides ?? [];
  const activeSlide = slides[slideIdx];
  const slideRevealed = activeSlide ? revealedSlides.has(activeSlide.awardId) : false;

  return (
    <main className="min-h-screen bg-obsidian pb-12 text-ink">
      {/* Live Toast */}
      {toast && (
        <div
          className={cn(
            'fixed right-4 top-20 z-50 border px-4 py-2.5 font-mono text-xs uppercase tracking-wider',
            toast.kind === 'ok'
              ? 'border-emerald-signal bg-obsidian text-emerald-bright'
              : 'border-crimson bg-obsidian text-crimson-bright'
          )}
        >
          {toast.text}
        </div>
      )}

      {/* Top Live Telemetry Strip */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-graphite px-4 py-3">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  'h-2.5 w-2.5 rounded-full',
                  waveActive ? 'animate-pulse bg-crimson' : 'bg-emerald-signal'
                )}
              />
              <span className="font-mono text-xs font-bold uppercase tracking-[0.2em]">
                MC // CAST
              </span>
            </div>
            {feed && <PhaseBadge phase={feed.phase} waveActive={waveActive} />}
            <span className="border border-hairline bg-obsidian px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-muted">
              {authRole === 'ADMIN' ? 'ADMIN BYPASS' : 'CASTER PIN'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleUnlockAudio}
              className={cn(
                'flex h-11 items-center gap-1.5 border px-3 font-mono text-[10px] font-bold uppercase tracking-wider',
                audioUnlocked
                  ? 'border-emerald-signal/60 bg-emerald-signal/10 text-emerald-bright'
                  : 'border-amber-signal bg-amber-signal/20 text-amber-bright'
              )}
            >
              <Volume2 className="h-3.5 w-3.5" />
              {audioUnlocked ? 'PA READY' : 'TAP TO ENABLE AUDIO'}
            </button>

            <button
              type="button"
              onClick={() => void fetchFeed()}
              className="flex h-11 items-center gap-1.5 border border-hairline bg-carbon px-3 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="flex h-11 items-center gap-1.5 border border-hairline bg-carbon px-3 font-mono text-[10px] uppercase tracking-wider text-titanium hover:border-crimson hover:text-crimson-bright"
            >
              <LogOut className="h-3.5 w-3.5" />
              Lock
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 pt-5">
        {pollError && (
          <div className="border border-crimson/60 bg-crimson/10 px-4 py-2.5 font-mono text-xs text-crimson-bright">
            {pollError}
          </div>
        )}

        {/* KPI Bar */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { label: 'ALIVE', value: feed?.aliveCount ?? '—', tone: 'text-emerald-bright' },
            {
              label: 'ELIMS (5M)',
              value: feed?.eliminationsLast5Min ?? '—',
              tone: (feed?.eliminationsLast5Min ?? 0) > 0 ? 'text-crimson-bright' : 'text-ink',
            },
            {
              label: 'RESTRICTED',
              value: feed?.activeRestrictedCount ?? '—',
              tone: (feed?.activeRestrictedCount ?? 0) > 0 ? 'text-amber-bright' : 'text-titanium',
            },
            {
              label: 'TOP STREAK',
              value: feed?.topStreakTags ?? '—',
              tone: 'text-ink',
            },
            {
              label: waveActive ? 'WAVE LEFT' : 'NEXT SIGNAL',
              value: waveCountdownMs > 0 ? formatCountdown(waveCountdownMs) : '--:--',
              tone: waveActive ? 'text-crimson-bright' : 'text-amber-bright',
            },
          ].map((k) => (
            <div key={k.label} className="border border-hairline bg-graphite p-3.5">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                {k.label}
              </p>
              <p className={cn('tabular mt-1.5 font-mono text-3xl font-bold', k.tone)}>
                {k.value}
              </p>
            </div>
          ))}
        </section>

        {/* Proximity Tension Meter */}
        <section className="border border-hairline bg-graphite p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio
                className={cn(
                  'h-4 w-4',
                  prox?.suppressedReason === 'NONE' && prox.closestBand === '<15m'
                    ? 'animate-pulse text-crimson-bright'
                    : 'text-titanium'
                )}
              />
              <span className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
                Coarse Proximity Tension Meter
              </span>
            </div>
            <span className="tabular font-mono text-xs font-bold uppercase text-amber-bright">
              {prox?.suppressedReason === 'DARK_PHASE'
                ? 'DARK STEALTH — PROXIMITY SUPPRESSED'
                : prox?.suppressedReason === 'LOW_GPS_SAMPLE'
                  ? 'AWAITING ACCURATE GPS SAMPLE'
                  : prox?.closestBand
                    ? `${prox.activeHotPairsCount} HOT PAIR(S) • ${prox.closestBand.toUpperCase()}`
                    : 'ALL PAIRS > 60M'}
            </span>
          </div>
          <div className="mt-3 h-3 w-full overflow-hidden border border-hairline bg-obsidian">
            <div
              className={cn(
                'h-full transition-all duration-700',
                proxPct >= 90
                  ? 'bg-crimson'
                  : proxPct >= 60
                    ? 'bg-amber-signal'
                    : 'bg-emerald-signal'
              )}
              style={{ width: `${proxPct}%` }}
            />
          </div>
          <p className="mt-2 font-mono text-[10px] text-muted">
            Zero exact coordinates or decimals ever leave the server. Sector names unlock only when crowd guard threshold is met.
          </p>
        </section>

        {/* ==================== CEREMONY MODE TAKEOVER (ENDED) ==================== */}
        {feed?.phase === 'ENDED' && slides.length > 0 && activeSlide && (
          <section className="border border-amber-signal bg-graphite p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
              <div className="flex items-center gap-2 text-amber-bright">
                <Award className="h-4 w-4" />
                <span className="font-mono text-xs font-bold uppercase tracking-[0.2em]">
                  Ceremony Prompter • Slide {slideIdx + 1} / {slides.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => casterAudio.playChampionSting()}
                className="flex h-12 items-center gap-2 bg-amber-signal px-4 font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright"
              >
                <Sparkles className="h-4 w-4" />
                Play Champion Sting
              </button>
            </div>

            <div className="mt-5 border border-hairline bg-obsidian p-6 text-center">
              <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-amber-bright">
                {activeSlide.title}
              </p>
              <p className="mt-3 text-lg font-medium text-ink">
                &ldquo;{activeSlide.subtitle}&rdquo;
              </p>

              <div className="mt-6">
                {slideRevealed ? (
                  <div className="border border-emerald-signal/60 bg-emerald-signal/10 p-5">
                    <p className="font-sans text-3xl font-bold tracking-tight text-ink">
                      {activeSlide.winnerDisplayName || 'UNCLAIMED'}
                    </p>
                    <p className="tabular mt-1 font-mono text-xs text-emerald-bright">
                      {activeSlide.winnerPublicCode || '—'} • {activeSlide.metricValueFormatted}
                      {activeSlide.metricContext ? ` • ${activeSlide.metricContext}` : ''}
                    </p>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setRevealedSlides((prev) => {
                        const next = new Set(prev);
                        next.add(activeSlide.awardId);
                        return next;
                      })
                    }
                    className="inline-flex h-14 items-center gap-2 bg-crimson px-8 font-mono text-xs font-bold uppercase tracking-[0.2em] text-ink hover:bg-crimson-bright"
                  >
                    <Eye className="h-4 w-4" />
                    Tap to Reveal Winner Name
                  </button>
                )}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={slideIdx === 0}
                onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
                className="h-12 flex-1 border border-hairline-active bg-carbon font-mono text-xs uppercase tracking-wider text-ink disabled:opacity-30"
              >
                ← Previous
              </button>
              <button
                type="button"
                onClick={() =>
                  setRevealedSlides((prev) => {
                    const next = new Set(prev);
                    if (next.has(activeSlide.awardId)) next.delete(activeSlide.awardId);
                    else next.add(activeSlide.awardId);
                    return next;
                  })
                }
                className="flex h-12 items-center gap-1.5 border border-hairline bg-obsidian px-4 font-mono text-[10px] uppercase tracking-wider text-muted hover:text-ink"
              >
                <EyeOff className="h-3.5 w-3.5" />
                Toggle Hide
              </button>
              <button
                type="button"
                disabled={slideIdx >= slides.length - 1}
                onClick={() => setSlideIdx((i) => Math.min(slides.length - 1, i + 1))}
                className="h-12 flex-1 border border-hairline-active bg-carbon font-mono text-xs uppercase tracking-wider text-ink disabled:opacity-30"
              >
                Next Award →
              </button>
            </div>
          </section>
        )}

        {/* Main 2-Column One-Hand Cockpit */}
        <div className="grid gap-5 lg:grid-cols-12">
          {/* LEFT: Live Hype Deck */}
          <section className="flex flex-col gap-3 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-[0.18em]">
                <Flame className="h-4 w-4 text-crimson-bright" />
                Live Hype Deck ({feed?.cues.length ?? 0})
              </h2>
              {feed?.casterHinglishFlavor && (
                <span className="border border-amber-signal/50 bg-amber-signal/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-amber-bright">
                  HINGLISH ON
                </span>
              )}
            </div>

            {(feed?.cues ?? []).length === 0 ? (
              <div className="border border-hairline bg-graphite p-8 text-center font-mono text-xs text-muted">
                All quiet in the booth. New drama cues appear automatically.
              </div>
            ) : (
              (feed?.cues ?? []).map((cue) => (
                <article
                  key={cue.id}
                  className={cn('border p-4', URGENCY_STYLES[cue.urgency])}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                          URGENCY_BADGE[cue.urgency]
                        )}
                      >
                        {cue.urgency}
                      </span>
                      <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                        {cue.category}
                      </span>
                    </div>
                    <span className="font-mono text-[10px] text-muted">{cue.headline}</span>
                  </div>

                  <p className="mt-3 font-sans text-lg font-medium leading-snug text-ink sm:text-xl">
                    &ldquo;{cue.readAloudScript}&rdquo;
                  </p>

                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      disabled={actionBusy === `${cue.id}:SPOKEN`}
                      onClick={() => void handleCueAction(cue, 'SPOKEN')}
                      className="flex h-12 items-center justify-center gap-1.5 border border-emerald-signal/60 bg-emerald-signal/10 font-mono text-[11px] font-bold uppercase tracking-wider text-emerald-bright hover:bg-emerald-signal hover:text-obsidian disabled:opacity-40"
                    >
                      <Check className="h-4 w-4" />
                      Mark Spoken
                    </button>

                    {cue.safeToBroadcast && feed?.permissions.canTriggerDisplayBanners && (
                      <button
                        type="button"
                        disabled={actionBusy === `${cue.id}:PUSH_BANNER`}
                        onClick={() => void handleCueAction(cue, 'PUSH_BANNER')}
                        className="flex h-12 items-center justify-center gap-1.5 bg-amber-signal font-mono text-[11px] font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
                      >
                        <Megaphone className="h-4 w-4" />
                        Push Banner
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={actionBusy === `${cue.id}:DISMISSED`}
                      onClick={() => void handleCueAction(cue, 'DISMISSED')}
                      className="flex h-12 items-center justify-center gap-1.5 border border-hairline-active bg-obsidian font-mono text-[11px] uppercase tracking-wider text-titanium hover:border-ink hover:text-ink disabled:opacity-40"
                    >
                      <X className="h-4 w-4" />
                      Dismiss
                    </button>
                  </div>
                </article>
              ))
            )}

            {/* Recent Spoken Strip */}
            {(feed?.spokenHistory ?? []).length > 0 && (
              <div className="border border-hairline bg-graphite p-3">
                <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  Recently Read On Air
                </p>
                <div className="mt-2 flex flex-col gap-1">
                  {feed!.spokenHistory.map((h) => (
                    <p key={h.id} className="truncate font-mono text-[11px] text-titanium">
                      ✓ {h.headline}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* RIGHT: PA Soundboard + Heat Bars + Safe Broadcast */}
          <aside className="flex flex-col gap-5 lg:col-span-5">
            {/* 2x3 PA Soundboard */}
            <section className="border border-hairline bg-graphite p-4">
              <div className="flex items-center justify-between border-b border-hairline pb-3">
                <h2 className="font-mono text-xs font-bold uppercase tracking-[0.18em]">
                  PA Soundboard (Web Audio)
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    const next = !muted;
                    setMuted(next);
                    casterAudio.setMuted(next);
                  }}
                  className={cn(
                    'flex h-11 items-center gap-1.5 border px-3 font-mono text-[10px] font-bold uppercase tracking-wider',
                    muted
                      ? 'border-crimson bg-crimson/20 text-crimson-bright'
                      : 'border-hairline-active bg-carbon text-ink'
                  )}
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                  {muted ? 'MUTED' : 'LIVE'}
                </button>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    casterAudio.playWaveHorn();
                  }}
                  className="h-14 border border-amber-signal/70 bg-amber-signal/15 font-mono text-xs font-bold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian active:scale-[0.99]"
                >
                  Wave Horn
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    casterAudio.playCountdownTicks();
                  }}
                  className="h-14 border border-hairline-active bg-carbon font-mono text-xs font-bold uppercase tracking-wider text-ink hover:border-ink active:scale-[0.99]"
                >
                  10s Countdown
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    casterAudio.playSignalDark();
                  }}
                  className="h-14 border border-hairline-active bg-obsidian font-mono text-xs font-bold uppercase tracking-wider text-titanium hover:border-ink hover:text-ink active:scale-[0.99]"
                >
                  Signal Dark
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    casterAudio.playElimination();
                  }}
                  className="h-14 border border-crimson/70 bg-crimson/15 font-mono text-xs font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink active:scale-[0.99]"
                >
                  Elimination
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    const active = casterAudio.toggleFinalePulse();
                    setPulseOn(active);
                  }}
                  className={cn(
                    'h-14 border font-mono text-xs font-bold uppercase tracking-wider active:scale-[0.99]',
                    pulseOn
                      ? 'animate-pulse border-crimson bg-crimson text-ink'
                      : 'border-hairline-active bg-carbon text-ink hover:border-crimson'
                  )}
                >
                  {pulseOn ? 'Stop 1v1 Pulse' : '1v1 Pulse Loop'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioUnlocked(true);
                    casterAudio.playChampionSting();
                  }}
                  className="h-14 border border-emerald-signal/70 bg-emerald-signal/15 font-mono text-xs font-bold uppercase tracking-wider text-emerald-bright hover:bg-emerald-signal hover:text-obsidian active:scale-[0.99]"
                >
                  Champion Sting
                </button>
              </div>

              {/* Volume + Auto-Fire Toggle */}
              <div className="mt-4 flex flex-col gap-3 border-t border-hairline pt-3">
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    GAIN
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={volume}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setVolume(v);
                      casterAudio.setVolume(v);
                    }}
                    className="flex-1 accent-amber-signal"
                  />
                  <span className="tabular w-10 text-right font-mono text-[10px] text-ink">
                    {Math.round(volume * 100)}%
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setAutoFire((v) => !v)}
                  className={cn(
                    'flex h-11 items-center justify-between border px-3 font-mono text-[10px] uppercase tracking-wider',
                    autoFire
                      ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                      : 'border-hairline bg-obsidian text-muted'
                  )}
                >
                  <span>Auto-Fire SFX (Wave / Elim)</span>
                  <span className="font-bold">{autoFire ? 'ON' : 'OFF (DEFAULT)'}</span>
                </button>
                <p className="font-mono text-[9px] text-muted">
                  Anti-echo: Unmute Stage Audio on EITHER /display OR /admin/cast (Auto-Fire) — not both on the same PA mixer.
                </p>
              </div>
            </section>

            {/* Optional Wave Control (Admin or delegated Caster only!) */}
            {feed?.permissions.canTriggerWaves && (
              <section className="border border-hairline bg-graphite p-4">
                <div className="flex items-center gap-2 border-b border-hairline pb-2.5">
                  <Waves className="h-3.5 w-3.5 text-amber-bright" />
                  <h2 className="font-mono text-xs font-bold uppercase tracking-[0.18em]">
                    Wave Switch
                  </h2>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={waveActive || actionBusy === 'wave:LAUNCH_WAVE'}
                    onClick={() => void handleWaveControl('LAUNCH_WAVE')}
                    className="h-12 bg-amber-signal font-mono text-[11px] font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-35"
                  >
                    Launch 3m Wave
                  </button>
                  <button
                    type="button"
                    disabled={!waveActive || actionBusy === 'wave:END_WAVE'}
                    onClick={() => void handleWaveControl('END_WAVE')}
                    className="h-12 border border-crimson/70 bg-crimson/15 font-mono text-[11px] font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-35"
                  >
                    End Wave (Dark)
                  </button>
                </div>
              </section>
            )}

            {/* Sector Heat Bars (< 2 Masked!) */}
            <section className="border border-hairline bg-graphite p-4">
              <h2 className="border-b border-hairline pb-2.5 font-mono text-xs font-bold uppercase tracking-[0.18em]">
                Sector Heat Bars (Masked &lt; 2)
              </h2>
              <div className="mt-3 flex flex-col gap-2">
                {(feed?.sectorHeat ?? []).map((s) => {
                  const n = s.countDisplay === '< 2' ? 1 : Number(s.countDisplay) || 0;
                  const pct = Math.min(100, (n / 8) * 100);
                  return (
                    <div key={s.sectorId} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span
                          className={cn(
                            'truncate',
                            s.status === 'LOCKED'
                              ? 'text-muted line-through'
                              : s.isHot
                                ? 'font-bold text-amber-bright'
                                : 'text-ink'
                          )}
                        >
                          {s.name}
                        </span>
                        <span className="tabular ml-2 text-titanium">{s.countDisplay}</span>
                      </div>
                      <div className="h-1.5 w-full bg-obsidian">
                        <div
                          className={cn(
                            'h-full',
                            s.status === 'LOCKED'
                              ? 'bg-hairline'
                              : s.isHot
                                ? 'bg-amber-signal'
                                : 'bg-titanium/60'
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Quick Safe Announcement */}
            {feed?.permissions.canTriggerDisplayBanners && (
              <section className="border border-hairline bg-graphite p-4">
                <h2 className="flex items-center gap-2 border-b border-hairline pb-2.5 font-mono text-xs font-bold uppercase tracking-[0.18em]">
                  <ShieldAlert className="h-3.5 w-3.5 text-emerald-bright" />
                  Safe /display Banner
                </h2>

                <div className="mt-3 grid grid-cols-1 gap-2">
                  {PREAPPROVED_SAFE_BANNERS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={announceBusy}
                      onClick={() => void sendAnnouncement(preset)}
                      className="h-12 border border-hairline bg-carbon px-3 text-left font-mono text-[11px] text-ink hover:border-amber-signal disabled:opacity-40"
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <div className="mt-3 flex flex-col gap-2 border-t border-hairline pt-3">
                  <div className="flex gap-2">
                    {(['INFO', 'WARNING', 'CRITICAL'] as AnnouncementLevel[]).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setAnnounceLevel(lvl)}
                        className={cn(
                          'h-10 flex-1 border font-mono text-[10px] font-bold uppercase',
                          announceLevel === lvl
                            ? lvl === 'CRITICAL'
                              ? 'border-crimson bg-crimson text-ink'
                              : lvl === 'WARNING'
                                ? 'border-amber-signal bg-amber-signal text-obsidian'
                                : 'border-ink bg-ink text-obsidian'
                            : 'border-hairline bg-obsidian text-muted'
                        )}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>

                  <input
                    type="text"
                    maxLength={110}
                    placeholder="Short spoiler-free announcement..."
                    value={announceText}
                    onChange={(e) => setAnnounceText(e.target.value)}
                    className="h-12 border border-hairline-active bg-obsidian px-3 font-mono text-xs text-ink placeholder:text-muted focus:border-amber-signal focus:outline-none"
                  />

                  {liveSanitize && !liveSanitize.allowed && (
                    <p className="border border-crimson/60 bg-crimson/10 px-2.5 py-2 font-mono text-[10px] text-crimson-bright">
                      BLOCKED: {liveSanitize.reason}
                    </p>
                  )}

                  <button
                    type="button"
                    disabled={
                      announceBusy || !announceText.trim() || (liveSanitize !== null && !liveSanitize.allowed)
                    }
                    onClick={() => void sendAnnouncement()}
                    className="h-12 bg-amber-signal font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-35"
                  >
                    {announceBusy ? 'Pushing...' : 'Push to /display'}
                  </button>
                </div>
              </section>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}
