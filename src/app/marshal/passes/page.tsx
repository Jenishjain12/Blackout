'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  LogOut,
  Search,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import { scheduleHarmonicChime, unlockAudio } from '@/lib/audio-core';
import type { PassBenefit } from '@/types/game';

interface LookupPlayer {
  playerId: string;
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  status: string;
  refreshmentRedeemedAt: number | null;
  jammingRedeemedAt: number | null;
}

type FlashState =
  | null
  | {
      kind: 'OK' | 'DUP' | 'ERR';
      title: string;
      subtitle: string;
      playerLabel?: string;
      detail?: string;
    };

export default function PassScannerPage() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [roleLabel, setRoleLabel] = useState<string>('');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);

  const [benefit, setBenefit] = useState<PassBenefit>('REFRESHMENT');
  const [deskLabel, setDeskLabel] = useState('Auditorium Foyer Desk');
  const [soundOn, setSoundOn] = useState(false);
  const [sessionCount, setSessionCount] = useState(0);
  const [flash, setFlash] = useState<FlashState>(null);

  const [manualQuery, setManualQuery] = useState('');
  const [manualResults, setManualResults] = useState<LookupPlayer[]>([]);
  const [manualBusy, setManualBusy] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<LookupPlayer | null>(null);

  const cooldownRef = useRef(0);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    apiFetch<{ authenticated: boolean; role?: string; actorLabel?: string }>('/api/passes/auth')
      .then((res) => {
        if (res.authenticated) {
          setAuthenticated(true);
          setRoleLabel(res.actorLabel || res.role || 'Staff');
        }
      })
      .catch(() => undefined)
      .finally(() => setAuthChecked(true));
  }, []);

  const handleScan = useCallback(
    async (raw: string, method: 'QR' | 'MANUAL' = 'QR', confirmManual = false) => {
      const now = Date.now();
      if (method === 'QR' && now < cooldownRef.current) return;
      if (method === 'QR') cooldownRef.current = now + 1_800;

      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);

      try {
        const res = await apiFetch<{
          ok: true;
          benefit: PassBenefit;
          redeemedAtMs: number;
          deskLabel: string;
          warning?: string | null;
          player: { publicCode: string; displayName: string; branch: string; year: string };
        }>('/api/passes/scan', {
          method: 'POST',
          body: JSON.stringify({
            qrPayloadOrCode: raw,
            benefit,
            deskLabel: deskLabel.trim() || 'Auditorium Desk',
            method,
            confirmManual,
          }),
        });
        setSessionCount((c) => c + 1);
        setConfirmTarget(null);
        if (soundOn) {
          unlockAudio();
          scheduleHarmonicChime({});
        }
        setFlash({
          kind: 'OK',
          title: `${res.benefit === 'JAMMING' ? 'DOOR CLEARED' : res.benefit === 'COMBINED' ? 'PASS CLEARED' : 'RATIONS ISSUED'}`,
          subtitle: res.warning || `${res.deskLabel} • ${formatTimeIST(res.redeemedAtMs)}`,
          playerLabel: `${res.player.publicCode} — ${res.player.displayName}`,
          detail: `${res.player.branch} • ${res.player.year}`,
        });
        flashTimerRef.current = setTimeout(() => setFlash(null), 2_200);
      } catch (err) {
        const e = err as ApiFetchError & {
          code?: string;
          existingRedemption?: { redeemedAt?: number | null; deskLabel?: string | null; actorRole?: string | null };
          player?: { publicCode?: string; displayName?: string };
        };
        if (e.status === 409) {
          // Hold crimson screen until volunteer explicitly taps Acknowledge & Next!
          setFlash({
            kind: 'DUP',
            title: 'ALREADY REDEEMED',
            subtitle: e.message || 'Duplicate pass blocked.',
            playerLabel: e.player ? `${e.player.publicCode ?? ''} — ${e.player.displayName ?? ''}` : undefined,
            detail: e.existingRedemption?.redeemedAt
              ? `Originally claimed at ${formatTimeIST(e.existingRedemption.redeemedAt)} (${e.existingRedemption.deskLabel || e.existingRedemption.actorRole || 'Desk'})`
              : undefined,
          });
        } else {
          setFlash({
            kind: 'ERR',
            title: e.code === 'WRONG_QR_TYPE' ? 'WRONG QR TYPE' : e.code || 'SCAN REJECTED',
            subtitle: e.message || 'Could not validate pass QR.',
          });
          flashTimerRef.current = setTimeout(() => setFlash(null), 3_000);
        }
      }
    },
    [benefit, deskLabel, soundOn]
  );

  // Camera-only Html5Qrcode viewfinder (zero <input type="file">!)
  useEffect(() => {
    if (!authenticated || typeof window === 'undefined') return;
    const id = 'blackout-pass-reader';
    const scanner = new Html5Qrcode(id);
    scannerRef.current = scanner;

    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decoded) => {
          void handleScan(decoded, 'QR');
        },
        () => undefined
      )
      .catch(() => undefined);

    return () => {
      scanner
        .stop()
        .then(() => scanner.clear())
        .catch(() => undefined);
    };
  }, [authenticated, handleScan]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await apiFetch<{ ok: true; actorLabel: string }>('/api/passes/auth', {
        method: 'POST',
        body: JSON.stringify({ pin: pin.trim() }),
      });
      setRoleLabel(res.actorLabel);
      setAuthenticated(true);
      setPin('');
    } catch (err) {
      const apiErr = err as ApiFetchError;
      setPinError(apiErr.message || 'Invalid Pass Desk PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleLookup = async () => {
    if (!manualQuery.trim()) return;
    setManualBusy(true);
    try {
      const res = await apiFetch<{ ok: true; players: LookupPlayer[] }>(
        `/api/passes/lookup?query=${encodeURIComponent(manualQuery.trim())}`
      );
      setManualResults(res.players);
    } catch {
      setManualResults([]);
    } finally {
      setManualBusy(false);
    }
  };

  if (!authChecked) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian text-muted">
        <Loader2 className="h-5 w-5 animate-spin" />
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-obsidian px-5 text-ink">
        <div className="w-full max-w-sm border border-hairline bg-graphite p-6">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-amber-bright">
            BLACKOUT // SAFE HOUSE DESK
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">Pass Scanner Cockpit</h1>
          <p className="mt-1 text-xs text-muted">
            Sign in with the Pass Desk PIN, or open via an active Marshal/Admin session.
          </p>
          {pinError && (
            <div className="mt-4 border border-crimson bg-crimson/10 p-3 text-xs text-crimson-bright">
              {pinError}
            </div>
          )}
          <form onSubmit={handleLogin} className="mt-4 flex flex-col gap-3">
            <input
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Desk PIN"
              className="touch-target border border-hairline-active bg-obsidian px-4 py-3 text-center font-mono text-xl tracking-[0.3em] text-ink"
            />
            <button
              type="submit"
              disabled={pinBusy || pin.trim().length < 4}
              className="touch-target bg-amber-signal py-3 font-mono text-xs font-bold uppercase tracking-[0.18em] text-obsidian disabled:opacity-40"
            >
              {pinBusy ? 'Verifying...' : 'Unlock Scanner'}
            </button>
          </form>
          <Link
            href="/marshal"
            className="mt-4 block text-center font-mono text-[10px] uppercase tracking-wider text-muted hover:text-ink"
          >
            ← Back to Marshal Console
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-obsidian pb-12 text-ink">
      <header className="flex items-center justify-between border-b border-hairline bg-graphite px-4 py-3">
        <div className="flex items-center gap-3">
          <Link href="/marshal" className="text-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.16em]">
              Pass Scanner
            </p>
            <p className="font-mono text-[10px] text-amber-bright">
              {roleLabel} • {sessionCount} SCANNED
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!soundOn) unlockAudio();
              setSoundOn((v) => !v);
            }}
            className="flex h-11 w-11 items-center justify-center border border-hairline bg-carbon text-titanium"
            aria-label="Toggle scan chime"
          >
            {soundOn ? <Volume2 className="h-4 w-4 text-emerald-bright" /> : <VolumeX className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={async () => {
              await apiFetch('/api/passes/logout', { method: 'POST' }).catch(() => undefined);
              setAuthenticated(false);
            }}
            className="flex h-11 w-11 items-center justify-center border border-hairline bg-carbon text-titanium"
            aria-label="Lock scanner"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="mx-auto flex max-w-md flex-col gap-4 p-4">
        {/* Benefit Switcher & Desk Label */}
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { id: 'REFRESHMENT', label: 'FOOD / RATIONS' },
              { id: 'JAMMING', label: 'JAMMING DOOR' },
            ] as const
          ).map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBenefit(b.id)}
              className={cn(
                'touch-target border font-mono text-[11px] font-bold uppercase tracking-wider',
                benefit === b.id
                  ? 'border-amber-signal bg-amber-signal text-obsidian'
                  : 'border-hairline bg-graphite text-titanium'
              )}
            >
              {b.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={deskLabel}
          onChange={(e) => setDeskLabel(e.target.value)}
          placeholder="Desk Label (e.g. Foyer Table 1)"
          className="touch-target border border-hairline-active bg-graphite px-3 font-mono text-xs text-ink"
        />

        {/* Camera-only QR Viewfinder */}
        <div className="overflow-hidden border-2 border-hairline-active bg-black">
          <div id="blackout-pass-reader" className="min-h-[260px] w-full" />
        </div>

        {/* Manual BLK-XXX Fallback */}
        <section className="border border-hairline bg-graphite p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
            Dead-Battery Manual Lookup (BLK-XXX)
          </p>
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              value={manualQuery}
              onChange={(e) => setManualQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleLookup()}
              placeholder="e.g. BLK-042 or Name"
              className="touch-target flex-1 border border-hairline-active bg-obsidian px-3 font-mono text-xs text-ink"
            />
            <button
              type="button"
              onClick={() => void handleLookup()}
              disabled={manualBusy}
              className="touch-target inline-flex items-center gap-1 border border-ink bg-ink px-4 font-mono text-[10px] font-bold uppercase text-obsidian"
            >
              <Search className="h-3.5 w-3.5" />
              Find
            </button>
          </div>
          {manualResults.length > 0 && (
            <div className="mt-3 flex flex-col gap-2">
              {manualResults.map((p) => (
                <div
                  key={p.playerId}
                  className="flex items-center justify-between gap-2 border border-hairline bg-obsidian p-2.5 text-xs"
                >
                  <div>
                    <p className="font-semibold text-ink">
                      {p.publicCode} • {p.displayName}
                    </p>
                    <p className="font-mono text-[10px] text-muted">
                      {p.branch} {p.year} • {p.status}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmTarget(p)}
                    className="border border-amber-signal px-2.5 py-1.5 font-mono text-[10px] font-bold uppercase text-amber-bright"
                  >
                    Redeem
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Explicit Manual Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5">
          <div className="w-full max-w-sm border border-amber-signal bg-graphite p-5 text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-amber-bright">
              Manual ID Check Required
            </p>
            <h2 className="mt-2 text-xl font-bold text-ink">
              {confirmTarget.publicCode} — {confirmTarget.displayName}
            </h2>
            <p className="mt-1 text-xs text-muted">
              Confirm visual ID / bib check before issuing {benefit}.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void handleScan(confirmTarget.publicCode, 'MANUAL', true)}
                className="touch-target bg-emerald-signal py-3 font-mono text-xs font-bold uppercase tracking-wider text-obsidian"
              >
                Confirm Visual Check &amp; Redeem
              </button>
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                className="touch-target border border-hairline py-2.5 font-mono text-[10px] uppercase text-titanium"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen Flash Overlay */}
      {flash && (
        <div
          className={cn(
            'fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-center',
            flash.kind === 'OK'
              ? 'bg-emerald-950/95 text-emerald-100'
              : flash.kind === 'DUP'
                ? 'bg-red-950/95 text-red-100'
                : 'bg-amber-950/95 text-amber-100'
          )}
        >
          {flash.kind === 'OK' ? (
            <CheckCircle2 className="h-16 w-16 text-emerald-bright" />
          ) : flash.kind === 'DUP' ? (
            <XCircle className="h-16 w-16 text-crimson-bright" />
          ) : (
            <AlertTriangle className="h-16 w-16 text-amber-bright" />
          )}
          <h2 className="mt-4 font-mono text-3xl font-black uppercase tracking-[0.14em]">
            {flash.title}
          </h2>
          {flash.playerLabel && (
            <p className="mt-2 text-lg font-bold text-white">{flash.playerLabel}</p>
          )}
          <p className="mt-2 max-w-xs text-sm opacity-90">{flash.subtitle}</p>
          {flash.detail && (
            <p className="mt-2 font-mono text-xs opacity-80">{flash.detail}</p>
          )}
          {flash.kind === 'DUP' && (
            <button
              type="button"
              onClick={() => setFlash(null)}
              className="touch-target mt-8 border-2 border-white bg-white px-8 py-3 font-mono text-xs font-bold uppercase tracking-[0.16em] text-black"
            >
              Acknowledge &amp; Next
            </button>
          )}
        </div>
      )}
    </main>
  );
}
