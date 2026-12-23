'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, Check, Loader2, ShieldAlert } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import type { PlayerPrivateWarning } from '@/types/game';

interface ComplianceWarningModalProps {
  warning: PlayerPrivateWarning | null | undefined;
  onAcknowledged?: () => void;
}

/**
 * Blocking Official Compliance Warning modal displayed live via onSnapshot
 * whenever `activeWarning.requiresAck && !activeWarning.acknowledgedAtMs`.
 * Never reveals reporter/hunter identity — always framed as Event Control.
 */
export function ComplianceWarningModal({
  warning,
  onAcknowledged,
}: ComplianceWarningModalProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visible = Boolean(warning && warning.requiresAck && !warning.acknowledgedAtMs);

  const handleAck = async () => {
    if (!warning || !confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/play/acknowledge-warning', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          warningId: warning.warningId,
          confirmed: true,
        }),
      });
      setConfirmed(false);
      onAcknowledged?.();
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Unable to record acknowledgement.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {visible && warning && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
        >
          <motion.div
            initial={{ scale: 0.96, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            className="w-full max-w-md border-2 border-amber-signal bg-graphite"
          >
            <div className="flex items-center justify-between border-b border-amber-signal/50 bg-amber-signal/15 px-5 py-3">
              <div className="flex items-center gap-2 text-amber-bright">
                <ShieldAlert className="h-5 w-5" />
                <span className="font-mono text-xs font-bold uppercase tracking-[0.18em]">
                  OFFICIAL WARNING — STRIKE {warning.strikeNumber}/2
                </span>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink/80">
                EVENT CONTROL
              </span>
            </div>

            <div className="p-5">
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                REASON: {warning.reasonLabel}
              </p>

              <p className="mt-3 border border-hairline bg-obsidian p-3.5 text-sm leading-relaxed text-ink">
                {warning.message}
              </p>

              <p className="mt-3 text-xs leading-relaxed text-crimson-bright">
                Do not remove, cover, or press your back QR placard against walls/pillars. A repeat confirmed violation may result in immediate disqualification.
              </p>

              {error && (
                <div className="mt-3 flex items-start gap-2 border border-crimson/60 bg-crimson/10 p-2.5 text-xs text-crimson-bright">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => setConfirmed((v) => !v)}
                className={cn(
                  'touch-target mt-4 flex w-full items-center gap-3 border px-3.5 py-3 text-left text-xs transition',
                  confirmed
                    ? 'border-emerald-signal bg-emerald-signal/10 text-ink'
                    : 'border-hairline-active bg-obsidian text-titanium hover:border-ink'
                )}
              >
                <span
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center border',
                    confirmed
                      ? 'border-emerald-signal bg-emerald-signal text-obsidian'
                      : 'border-hairline-active bg-graphite'
                  )}
                >
                  {confirmed && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                </span>
                <span>
                  I have restored my back QR placard flat and unobstructed and understand the next confirmed violation can result in disqualification.
                </span>
              </button>

              <button
                type="button"
                disabled={!confirmed || busy}
                onClick={handleAck}
                className="touch-target mt-4 flex w-full items-center justify-center gap-2 bg-amber-signal py-3.5 font-mono text-xs font-bold uppercase tracking-[0.18em] text-obsidian transition hover:bg-amber-bright disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Confirming...
                  </>
                ) : (
                  'Acknowledge & Resume'
                )}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
