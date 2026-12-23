'use client';

import { useState } from 'react';
import { AlertTriangle, Compass, Loader2, ShieldAlert } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { formatTimeIST } from '@/lib/cn';
import type { PlayerRestrictionInfo } from '@/types/game';

function cardinalFromDeg(deg: number | null | undefined): string {
  if (deg === null || deg === undefined || !Number.isFinite(deg)) return '';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

interface RestrictedLockOverlayProps {
  restriction: PlayerRestrictionInfo;
  onAppealSubmitted: (updated: PlayerRestrictionInfo) => void;
}

export function RestrictedLockOverlay({
  restriction,
  onAppealSubmitted,
}: RestrictedLockOverlayProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cardinal = cardinalFromDeg(restriction.nearestSafeBearingDeg);
  const dist = restriction.nearestSafeDistanceMeters;

  const submitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || note.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        restriction: PlayerRestrictionInfo;
      }>('/api/play/restriction-appeal', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ note: note.trim() }),
      });
      onAppealSubmitted(res.restriction);
      setNote('');
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Could not submit release request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-obsidian/95 px-5 py-8 text-center backdrop-blur-sm">
      <div className="w-full max-w-sm border-2 border-crimson bg-graphite p-6">
        <ShieldAlert className="mx-auto h-10 w-10 text-crimson-bright" />
        <p className="mt-3 font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-crimson-bright">
          RESTRICTED — RED ZONE VIOLATION
        </p>
        <h2 className="mt-1.5 text-xl font-bold tracking-tight text-ink">
          {restriction.zoneName}
        </h2>

        <div className="mt-4 grid grid-cols-2 gap-2 border-y border-hairline py-3 font-mono text-[10px]">
          <div>
            <p className="uppercase text-muted">TRIGGERED</p>
            <p className="tabular mt-0.5 text-ink">
              {formatTimeIST(restriction.triggeredAtMs)}
            </p>
          </div>
          <div className="border-l border-hairline">
            <p className="uppercase text-muted">GPS ACCURACY</p>
            <p className="tabular mt-0.5 text-ink">
              {restriction.accuracyMeters > 0 ? `±${Math.round(restriction.accuracyMeters)}m` : 'Manual'}
            </p>
          </div>
        </div>

        {dist && cardinal ? (
          <div className="mt-4 flex items-center justify-center gap-3 border border-amber-signal/50 bg-amber-signal/10 px-4 py-3">
            <Compass
              className="h-6 w-6 shrink-0 text-amber-bright"
              style={{
                transform: `rotate(${restriction.nearestSafeBearingDeg ?? 0}deg)`,
              }}
            />
            <p className="font-mono text-xs font-bold uppercase tracking-wider text-amber-bright">
              Walk ~{dist}m {cardinal} to exit Red Zone
            </p>
          </div>
        ) : (
          <p className="mt-4 text-xs text-titanium">
            Step back onto valid outdoor campus grounds immediately.
          </p>
        )}

        <p className="mt-3 text-[11px] leading-relaxed text-muted">
          Eliminations, wave check-ins, and live target coordinates are locked until you are verified safe outside this Red Zone.
        </p>

        {restriction.appealStatus === 'PENDING' ? (
          <div className="mt-5 border border-emerald-signal/50 bg-emerald-signal/10 p-3 font-mono text-[10px] uppercase tracking-wider text-emerald-bright">
            Release request pending — find the nearest Marshal to unlock.
          </div>
        ) : (
          <form onSubmit={submitAppeal} className="mt-5 flex flex-col gap-2.5 text-left">
            {error && (
              <div className="flex items-start gap-1.5 border border-crimson/50 bg-crimson/10 p-2 text-[11px] text-crimson-bright">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <textarea
              rows={2}
              maxLength={240}
              required
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Explain (e.g., stepped out near Central Lawn)..."
              className="border border-hairline-active bg-obsidian p-2.5 text-xs text-ink outline-none focus:border-amber-signal"
            />
            <button
              type="submit"
              disabled={busy || note.trim().length < 3}
              className="touch-target flex items-center justify-center gap-2 bg-crimson px-4 py-3 font-mono text-xs font-bold uppercase tracking-[0.16em] text-ink hover:bg-crimson-bright disabled:opacity-40"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sending...
                </>
              ) : (
                'Appeal / Request Marshal Release'
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
