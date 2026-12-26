'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Check,
  Loader2,
  Shield,
  Tv,
  X,
} from 'lucide-react';
import { PhaseBadge } from '@/components/PhaseBadge';
import { QrScannerView } from '@/components/QrScannerModal';
import { useAuthUser, usePublicGameStream } from '@/hooks/useRealtimeGame';
import { apiFetch, ensureAnonymousSession, type ApiFetchError } from '@/lib/api-client';
import { parseQrPayload } from '@/lib/qr-utils';
import { cn } from '@/lib/cn';

export default function EntryPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuthUser();
  const { gameState, configured } = usePublicGameStream(5);

  const [joinCode, setJoinCode] = useState('');
  const [step, setStep] = useState<'CODE' | 'RULES'>('CODE');
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [gpsConsentAccepted, setGpsConsentAccepted] = useState(false);
  const [claimedName, setClaimedName] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Support deep link ?claim=ABCDEF
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const claim = params.get('claim');
    if (claim) {
      setJoinCode(claim.trim().toUpperCase().slice(0, 6));
    }
  }, []);

  const handleClaim = async (codeOverride?: string) => {
    const raw = (codeOverride ?? joinCode).trim().toUpperCase();
    if (!raw || raw.length < 4) {
      setError('Enter the 6-character Claim Code printed on the front of your lanyard.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await ensureAnonymousSession();
      const res = await apiFetch<{
        ok: true;
        player: { displayName: string; rulesAccepted: boolean };
      }>('/api/player/claim', {
        method: 'POST',
        requireAuth: true,
        anonymousFallback: true,
        body: JSON.stringify({ joinCode: raw }),
      });

      if (res.player.rulesAccepted) {
        router.push('/play');
        return;
      }
      setClaimedName(res.player.displayName);
      setStep('RULES');
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Could not claim badge.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptRules = async () => {
    if (!rulesAccepted || !gpsConsentAccepted) {
      setError('Confirm both the safety agreement and live GPS consent before entering.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/player/accept-rules', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ accepted: true }),
      });
      await apiFetch('/api/play/gps-consent', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ accepted: true }),
      });
      router.push('/play');
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Could not record rules acceptance.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQrDecoded = (decoded: string) => {
    setScannerOpen(false);
    const qr = parseQrPayload(decoded);
    const code = qr.kind === 'CLAIM' ? qr.token : decoded.trim().toUpperCase();
    setJoinCode(code.slice(0, 6));
    void handleClaim(decoded);
  };

  return (
    <main className="bg-tactical-grid flex min-h-screen flex-col justify-between bg-obsidian px-4 py-6 sm:px-6">
      {/* Top Status Bar */}
      <header className="mx-auto flex w-full max-w-md items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 bg-crimson" />
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-titanium">
            PRAVAH 2027 • SKIT
          </span>
        </div>
        {gameState ? (
          <PhaseBadge
            phase={gameState.phase}
            waveActive={gameState.activeWave?.status === 'ACTIVE'}
          />
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-widest text-muted">
            {configured ? 'CONNECTING' : 'OFFLINE SETUP'}
          </span>
        )}
      </header>

      {/* Center Card */}
      <motion.section
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="mx-auto my-8 w-full max-w-md"
      >
        <div className="mb-8 text-center">
          <h1 className="text-5xl font-bold tracking-[-0.04em] text-ink sm:text-6xl">
            BLACKOUT
          </h1>
          <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.26em] text-titanium">
            PRAVAH 2027 • SKIT JAIPUR
          </p>
          {gameState && gameState.totalCheckedIn > 0 && (
            <div className="mt-4 inline-flex items-center gap-3 border border-hairline bg-graphite px-3.5 py-1.5 font-mono text-[11px]">
              <span className="tabular text-ink font-semibold">
                {gameState.aliveCount > 0 ? gameState.aliveCount : gameState.totalCheckedIn}{' '}
                {gameState.aliveCount > 0 ? 'ALIVE' : 'CHECKED IN'}
              </span>
              <span className="h-3 w-px bg-hairline-active" />
              <span className="tabular text-muted">
                {gameState.totalEliminations} ELIMS
              </span>
            </div>
          )}
        </div>

        {/* Already signed-in quick resume */}
        {!authLoading && user?.isAnonymous && step === 'CODE' && (
          <button
            type="button"
            onClick={() => router.push('/play')}
            className="touch-target mb-4 flex w-full items-center justify-between border border-emerald-signal/40 bg-emerald-signal/10 px-4 py-3 text-left transition hover:border-emerald-signal"
          >
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-emerald-bright">
                ACTIVE SESSION DETECTED
              </p>
              <p className="mt-0.5 text-xs text-ink">Return to your Player Command HUD</p>
            </div>
            <ArrowRight className="h-4 w-4 text-emerald-bright" />
          </button>
        )}

        <div className="border border-hairline bg-graphite">
          <div className="h-[2px] w-full bg-crimson" />

          {step === 'CODE' ? (
            <div className="p-5 sm:p-6">
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
                  Badge Check-In Gate
                </h2>
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  NO APP INSTALL
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-titanium">
                Enter the 6-character claim code printed on the front of your BLACKOUT lanyard.
              </p>

              {error && (
                <div className="mt-4 flex items-start gap-2 border border-crimson/60 bg-crimson/10 p-3 text-xs text-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-crimson-bright" />
                  <span>{error}</span>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleClaim();
                }}
                className="mt-5 flex flex-col gap-3"
              >
                <input
                  type="text"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={6}
                  value={joinCode}
                  onChange={(e) => {
                    setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
                    setError(null);
                  }}
                  placeholder="A7K9M2"
                  aria-label="6-character badge claim code"
                  className="touch-target w-full border border-hairline-active bg-obsidian px-4 py-4 text-center font-mono text-3xl font-bold uppercase tracking-[0.35em] text-ink placeholder:text-zinc-700 outline-none focus:border-crimson"
                />

                <button
                  type="submit"
                  disabled={submitting || joinCode.trim().length < 6}
                  className="touch-target flex w-full items-center justify-center gap-2 bg-crimson px-5 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-ink transition hover:bg-crimson-bright disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Verifying Badge...
                    </>
                  ) : (
                    <>
                      Enter Game
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-hairline" />
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted">
                  OR
                </span>
                <div className="h-px flex-1 bg-hairline" />
              </div>

              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="touch-target mt-4 flex w-full items-center justify-center gap-2 border border-hairline-active bg-carbon px-4 py-3 font-mono text-xs font-semibold uppercase tracking-[0.14em] text-ink transition hover:border-ink"
              >
                <Camera className="h-4 w-4" />
                Scan Badge Claim QR
              </button>
            </div>
          ) : (
            <div className="p-5 sm:p-6">
              <div className="flex items-center gap-2 text-emerald-bright">
                <Shield className="h-4 w-4" />
                <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                  Safety Rules Contract
                </span>
              </div>
              <p className="mt-2 text-xs text-titanium">
                Badge verified for <strong className="text-ink">{claimedName}</strong>. Acknowledge all campus safety directives to unlock your HUD:
              </p>

              <ul className="mt-4 space-y-2 border border-hairline bg-obsidian p-4 text-[11px] leading-relaxed text-ink">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">01</span>
                  <span>
                    <strong>Back QR placement:</strong> Pin your A5 BLACKOUT QR placard flat and unobstructed on your <strong>outermost upper back</strong> (or back of your backpack). Loose jackets, hair, or straps must not cover it.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">02</span>
                  <span>
                    <strong>No wall-camping or blocking:</strong> Pressing your back flat against walls, pillars, or trees to hide your QR — or using friends to block behind you — carries strikes and DQ.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">03</span>
                  <span>
                    <strong>Zero contact:</strong> Walk only and scan cleanly from behind (~0.5–1.5m). No grabbing shoulders, pulling bags/shirts, or toy props.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">04</span>
                  <span>
                    <strong>Blackout Wave radar:</strong> Target locations stay dark between waves and light up live ONLY during active Blackout Waves — then vanish again.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">05</span>
                  <span>
                    <strong>No-Entry Safe Zones (Instant Elimination):</strong> Classrooms, labs, Gyandan Resource Centre library, and washrooms are strictly OFF-LIMITS during active play. Verified GPS inside triggers immediate elimination — ask a Marshal for a 10m exemption for emergencies.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-crimson-bright">06</span>
                  <span>
                    <strong>Live Device Rule (5-Min Limit):</strong> Keep your phone online, GPS enabled, and BLACKOUT open during active rounds. Turning off Location, disconnecting Internet, or closing the app starts a 5-minute recovery countdown—failing to restore connection/GPS before zero results in elimination. If your phone battery dies, visit a Marshal immediately for a phone-swap exemption.
                  </span>
                </li>
              </ul>

              {error && (
                <div className="mt-4 flex items-start gap-2 border border-crimson/60 bg-crimson/10 p-3 text-xs text-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-crimson-bright" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setRulesAccepted((v) => !v);
                  setError(null);
                }}
                className={cn(
                  'touch-target mt-4 flex w-full items-center gap-3 border px-3.5 py-3 text-left text-xs transition',
                  rulesAccepted
                    ? 'border-emerald-signal bg-emerald-signal/10 text-ink'
                    : 'border-hairline-active bg-carbon text-titanium hover:border-ink'
                )}
              >
                <span
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center border',
                    rulesAccepted
                      ? 'border-emerald-signal bg-emerald-signal text-obsidian'
                      : 'border-hairline-active bg-obsidian'
                  )}
                >
                  {rulesAccepted && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                </span>
                <span>
                  I agree to obey all SKIT Jaipur campus safety &amp; Two-Layer Zone rules (outer Yellow warning buffer = 20s exit timer; inner Red/No-Entry Safe Zones or outside boundary = immediate elimination). Confidential compliance photos may be snapped outdoors strictly of the upper back/backpack (no faces, washrooms, or private rooms) and deleted after Pravah 2027.
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setGpsConsentAccepted((v) => !v);
                  setError(null);
                }}
                className={cn(
                  'touch-target mt-2.5 flex w-full items-center gap-3 border px-3.5 py-3 text-left text-xs transition',
                  gpsConsentAccepted
                    ? 'border-emerald-signal bg-emerald-signal/10 text-ink'
                    : 'border-hairline-active bg-carbon text-titanium hover:border-ink'
                )}
              >
                <span
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center border',
                    gpsConsentAccepted
                      ? 'border-emerald-signal bg-emerald-signal text-obsidian'
                      : 'border-hairline-active bg-obsidian'
                  )}
                >
                  {gpsConsentAccepted && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                </span>
                <span>
                  I consent to live browser GPS tracking during this ~4-hour game (visible to coordinators, my assigned hunter, and during brief post-wave radar sweeps; deleted after the event).
                </span>
              </button>

              <button
                type="button"
                disabled={!rulesAccepted || !gpsConsentAccepted || submitting}
                onClick={handleAcceptRules}
                className="touch-target mt-4 flex w-full items-center justify-center gap-2 bg-crimson px-5 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-ink transition hover:bg-crimson-bright disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Activating HUD...
                  </>
                ) : (
                  'Accept & Enter /play'
                )}
              </button>
            </div>
          )}
        </div>

        {/* Spectator link */}
        <Link
          href="/display"
          className="touch-target mt-4 flex w-full items-center justify-center gap-2 border border-hairline bg-transparent px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-titanium transition hover:border-hairline-active hover:text-ink"
        >
          <Tv className="h-3.5 w-3.5" />
          Watch Live Public Ticker (/display)
        </Link>
      </motion.section>

      {/* Discrete Footer Links for Volunteers & Coordinators */}
      <footer className="mx-auto flex w-full max-w-md items-center justify-between border-t border-hairline pt-4 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        <span>SKIT JAIPUR</span>
        <div className="flex items-center gap-4">
          <Link href="/marshal" className="hover:text-ink transition">
            Marshal
          </Link>
          <Link href="/admin" className="hover:text-ink transition">
            Coordinator
          </Link>
        </div>
      </footer>

      {/* Claim QR Scanner Modal */}
      {scannerOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-obsidian p-4">
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4">
            <div className="flex items-center justify-between border-b border-hairline pb-3">
              <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
                Scan Badge Claim QR
              </span>
              <button
                type="button"
                onClick={() => setScannerOpen(false)}
                className="touch-target flex items-center justify-center border border-hairline bg-graphite px-2.5 text-titanium"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <QrScannerView
              active={scannerOpen}
              onScan={handleQrDecoded}
              helperText="Scan the small Claim QR on the front face of your lanyard"
            />
          </div>
        </div>
      )}
    </main>
  );
}
