'use client';

import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Keyboard,
  Loader2,
  ScanLine,
  X,
} from 'lucide-react';
import { QrScannerView } from '@/components/QrScannerModal';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import type { SectorDoc } from '@/types/game';

interface EliminationDrawerProps {
  open: boolean;
  mode: 'TAG' | 'CHECKPOINT';
  onClose: () => void;
  sectors: SectorDoc[];
  currentSectorId?: string | null;
  requireWaveCode?: boolean;
  codeLockoutUntilMs?: number | null;
  nowMs?: number;
  onSuccess: (message: string) => void;
}

/**
 * Full-screen mobile-first drawer for:
 *  - TAG: Scan target's back-mounted QR placard OR enter 4-digit code printed beneath it
 *  - CHECKPOINT: Scan outdoor Checkpoint QR poster during Blackout Wave
 */
export function EliminationDrawer({
  open,
  mode,
  onClose,
  sectors,
  currentSectorId,
  requireWaveCode = false,
  codeLockoutUntilMs,
  nowMs = 0,
  onSuccess,
}: EliminationDrawerProps) {
  const [tab, setTab] = useState<'QR' | 'CODE'>('QR');
  const [backupCode, setBackupCode] = useState('');
  const [waveCode, setWaveCode] = useState('');
  const [selectedSectorId, setSelectedSectorId] = useState(currentSectorId || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [scannerKey, setScannerKey] = useState(0);

  useEffect(() => {
    if (open) {
      setTab('QR');
      setBackupCode('');
      setWaveCode('');
      setError(null);
      setSuccessMsg(null);
      setSelectedSectorId(currentSectorId || '');
    }
  }, [open, mode, currentSectorId]);

  const lockoutSecondsLeft =
    codeLockoutUntilMs && codeLockoutUntilMs > nowMs
      ? Math.ceil((codeLockoutUntilMs - nowMs) / 1000)
      : 0;

  const submitTag = useCallback(
    async (method: 'QR' | 'CODE', tokenOrCode: string) => {
      if (submitting) return;
      setSubmitting(true);
      setError(null);
      try {
        const idempotencyKey =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

        const res = await apiFetch<{
          ok: true;
          eliminatedTargetName: string;
          newTargetName: string | null;
          gameEnded: boolean;
        }>('/api/play/tag', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            method,
            tokenOrCode,
            sectorId: selectedSectorId || undefined,
            idempotencyKey,
          }),
        });

        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([40, 30, 80]);
        }

        const msg = res.gameEnded
          ? `Victory confirmed! You eliminated ${res.eliminatedTargetName} and won BLACKOUT.`
          : `Elimination verified! Contract updated → ${res.newTargetName}`;
        setSuccessMsg(msg);
        onSuccess(msg);
        setTimeout(() => onClose(), 1300);
      } catch (err) {
        const e = err as ApiFetchError;
        setError(e.message || 'Verification failed.');
        if (method === 'QR') {
          // Reset scanner so player can retry scanning
          setTimeout(() => setScannerKey((k) => k + 1), 600);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [submitting, selectedSectorId, onSuccess, onClose]
  );

  const submitCheckpoint = useCallback(
    async (checkpointToken: string) => {
      if (submitting) return;
      setSubmitting(true);
      setError(null);
      try {
        const res = await apiFetch<{ ok: true; message: string }>('/api/play/checkpoint', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            checkpointToken,
            waveCode: waveCode.trim() || undefined,
          }),
        });

        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate([30, 40, 30]);
        }
        setSuccessMsg(res.message);
        onSuccess(res.message);
        setTimeout(() => onClose(), 1300);
      } catch (err) {
        const e = err as ApiFetchError;
        setError(e.message || 'Checkpoint scan failed.');
        setTimeout(() => setScannerKey((k) => k + 1), 600);
      } finally {
        setSubmitting(false);
      }
    },
    [submitting, waveCode, onSuccess, onClose]
  );

  const handleQrScan = useCallback(
    (decodedText: string) => {
      if (mode === 'TAG') {
        void submitTag('QR', decodedText);
      } else {
        void submitCheckpoint(decodedText);
      }
    },
    [mode, submitTag, submitCheckpoint]
  );

  const handleCodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = backupCode.replace(/\D/g, '').slice(0, 4);
    if (clean.length !== 4) {
      setError('Enter all 4 digits from inside your target’s badge flap.');
      return;
    }
    void submitTag('CODE', clean);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex flex-col bg-obsidian"
        >
          {/* Top Bar */}
          <div className="flex items-center justify-between border-b border-hairline bg-graphite px-4 py-3">
            <div className="flex items-center gap-2.5">
              <ScanLine
                className={cn(
                  'h-4 w-4',
                  mode === 'TAG' ? 'text-crimson-bright' : 'text-amber-bright'
                )}
              />
              <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
                {mode === 'TAG' ? 'ELIMINATE TARGET' : 'CHECKPOINT CHECK-IN'}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close scanner"
              className="touch-target flex items-center justify-center border border-hairline bg-carbon px-2 text-titanium hover:border-hairline-active hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Mode Tabs (only for TAG) */}
          {mode === 'TAG' && (
            <div className="grid grid-cols-2 border-b border-hairline bg-obsidian">
              <button
                type="button"
                onClick={() => {
                  setTab('QR');
                  setError(null);
                  setScannerKey((k) => k + 1);
                }}
                className={cn(
                  'touch-target flex items-center justify-center gap-2 border-b-2 font-mono text-xs font-semibold uppercase tracking-[0.14em] transition',
                  tab === 'QR'
                    ? 'border-crimson text-ink bg-graphite'
                    : 'border-transparent text-muted hover:text-titanium'
                )}
              >
                <Camera className="h-3.5 w-3.5" />
                Scan QR
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('CODE');
                  setError(null);
                }}
                className={cn(
                  'touch-target flex items-center justify-center gap-2 border-b-2 font-mono text-xs font-semibold uppercase tracking-[0.14em] transition',
                  tab === 'CODE'
                    ? 'border-crimson text-ink bg-graphite'
                    : 'border-transparent text-muted hover:text-titanium'
                )}
              >
                <Keyboard className="h-3.5 w-3.5" />
                4-Digit Code
              </button>
            </div>
          )}

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-4 py-5">
            <div className="mx-auto flex w-full max-w-md flex-col gap-4">
              {successMsg ? (
                <motion.div
                  initial={{ scale: 0.96, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  className="border border-emerald-signal/60 bg-emerald-signal/10 p-6 text-center"
                >
                  <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-signal" />
                  <p className="mt-3 font-mono text-xs uppercase tracking-[0.18em] text-emerald-bright">
                    VERIFIED
                  </p>
                  <p className="mt-2 text-sm text-ink">{successMsg}</p>
                </motion.div>
              ) : (
                <>
                  {/* Optional sector tag dropdown for accurate /display map ripple */}
                  {mode === 'TAG' && sectors.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <label className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                        Current Outdoor Sector (Optional)
                      </label>
                      <select
                        value={selectedSectorId}
                        onChange={(e) => setSelectedSectorId(e.target.value)}
                        className="touch-target border border-hairline bg-graphite px-3 font-mono text-xs text-ink outline-none focus:border-hairline-active"
                      >
                        <option value="">Auto / Unspecified</option>
                        {sectors.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.shortCode} — {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Optional rotating anti-photo PIN for Checkpoint */}
                  {mode === 'CHECKPOINT' && requireWaveCode && (
                    <div className="flex flex-col gap-1.5">
                      <label className="font-mono text-[10px] uppercase tracking-[0.16em] text-amber-bright">
                        4-Char Rotating Wave PIN (Shown at Poster)
                      </label>
                      <input
                        type="text"
                        maxLength={4}
                        value={waveCode}
                        onChange={(e) => setWaveCode(e.target.value.toUpperCase())}
                        placeholder="e.g. K7M2"
                        className="touch-target border border-amber-signal/60 bg-graphite px-3 text-center font-mono text-lg uppercase tracking-[0.35em] text-ink outline-none focus:border-amber-bright"
                      />
                    </div>
                  )}

                  {/* Error Alert */}
                  {error && (
                    <div className="flex items-start gap-2.5 border border-crimson/60 bg-crimson/10 p-3">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-crimson-bright" />
                      <p className="text-xs leading-relaxed text-ink">{error}</p>
                    </div>
                  )}

                  {/* QR Viewfinder Tab */}
                  {(mode === 'CHECKPOINT' || tab === 'QR') && (
                    <div className="relative">
                      <QrScannerView
                        key={scannerKey}
                        active={open && (mode === 'CHECKPOINT' || tab === 'QR') && !submitting}
                        onScan={handleQrScan}
                        onFallbackToCode={mode === 'TAG' ? () => setTab('CODE') : undefined}
                        helperText={
                          mode === 'TAG'
                            ? 'Aim at your target’s back-mounted A5 QR placard from behind (~0.5–1.5m)'
                            : 'Scan any official A4 outdoor BLACKOUT Checkpoint poster'
                        }
                      />
                      {submitting && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-obsidian/85">
                          <Loader2 className="h-7 w-7 animate-spin text-ink" />
                          <span className="font-mono text-xs uppercase tracking-widest text-titanium">
                            Verifying...
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 4-Digit Backup Code Tab */}
                  {mode === 'TAG' && tab === 'CODE' && (
                    <form onSubmit={handleCodeSubmit} className="flex flex-col gap-4">
                      <div className="border border-hairline bg-graphite p-5 text-center">
                        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                          4-DIGIT CODE BELOW BACK QR
                        </p>
                        <input
                          type="tel"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={4}
                          autoFocus
                          disabled={lockoutSecondsLeft > 0 || submitting}
                          value={backupCode}
                          onChange={(e) => {
                            setBackupCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                            setError(null);
                          }}
                          placeholder="0000"
                          className="tabular mt-4 w-full border border-hairline-active bg-obsidian py-4 text-center font-mono text-4xl font-bold tracking-[0.45em] text-ink outline-none focus:border-crimson disabled:opacity-40"
                        />
                        {lockoutSecondsLeft > 0 ? (
                          <p className="tabular mt-3 font-mono text-xs text-crimson-bright">
                            RATE-LIMITED — RETRY IN {lockoutSecondsLeft}s
                          </p>
                        ) : (
                          <p className="mt-3 text-xs text-muted">
                            Can&apos;t lock the back QR in dim light or motion? Enter the 4-digit code printed directly beneath it. 5 wrong tries in 2m triggers a 3m lockout.
                          </p>
                        )}
                      </div>

                      <button
                        type="submit"
                        disabled={
                          submitting ||
                          lockoutSecondsLeft > 0 ||
                          backupCode.replace(/\D/g, '').length !== 4
                        }
                        className="touch-target flex items-center justify-center gap-2 bg-crimson px-5 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink transition hover:bg-crimson-bright disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {submitting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Verifying...
                          </>
                        ) : (
                          'Confirm Elimination'
                        )}
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Safety footer reminder */}
          <div className="border-t border-hairline bg-graphite px-4 py-2.5 text-center font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            NO RUNNING • NO PHYSICAL CONTACT • NEVER TAG IN SAFE ZONES
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
