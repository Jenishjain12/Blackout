'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, MapPinOff, RefreshCw, WifiOff } from 'lucide-react';
import { cn, formatCountdown } from '@/lib/cn';

interface LivenessRecoveryBannerProps {
  gpsState: string;
  gpsOffExpiresAtMs: number | null;
  isNetworkOffline: boolean;
  offlineExpiresAtMs: number | null;
  exemptUntilMs?: number | null;
  recoveredToast: boolean;
  nowMs: number;
  onRetryNow: () => void;
}

export function LivenessRecoveryBanner({
  gpsState,
  gpsOffExpiresAtMs,
  isNetworkOffline,
  offlineExpiresAtMs,
  exemptUntilMs,
  recoveredToast,
  nowMs,
  onRetryNow,
}: LivenessRecoveryBannerProps) {
  const [tickNow, setTickNow] = useState(nowMs);

  const isExempt = Boolean(exemptUntilMs && exemptUntilMs > tickNow);
  const showGpsOff =
    !isExempt &&
    (gpsState === 'PERMISSION_DENIED' ||
      gpsState === 'UNAVAILABLE' ||
      Boolean(gpsOffExpiresAtMs));
  const showOffline = !isExempt && isNetworkOffline;

  useEffect(() => {
    setTickNow(nowMs);
  }, [nowMs]);

  useEffect(() => {
    if (!showGpsOff && !showOffline) return;
    const id = setInterval(() => setTickNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [showGpsOff, showOffline]);

  if (recoveredToast) {
    return (
      <div className="border-b border-emerald-signal bg-emerald-signal/15 px-4 py-2.5 text-center font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-bright">
        <CheckCircle2 className="mr-1.5 inline h-3.5 w-3.5" />
        Signal &amp; Location restored — timer cleared.
      </div>
    );
  }

  if (isExempt) {
    const left = Math.max(0, (exemptUntilMs ?? tickNow) - tickNow);
    return (
      <div className="border-b border-hairline-active bg-carbon px-4 py-2 text-center font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-titanium">
        Liveness Exempt — {formatCountdown(left)} left (Phone Swap / Signal Grace)
      </div>
    );
  }

  if (showOffline) {
    const leftMs = offlineExpiresAtMs ? Math.max(0, offlineExpiresAtMs - tickNow) : 300_000;
    return (
      <div className="border-b-2 border-crimson bg-crimson/20 px-4 py-3 text-ink">
        <div className="mx-auto flex max-w-md flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-mono text-xs font-bold uppercase tracking-[0.14em] text-crimson-bright">
              <WifiOff className="h-4 w-4 animate-pulse" />
              CONNECTION LOST
            </span>
            <span className="tabular font-mono text-sm font-bold text-ink">
              {formatCountdown(leftMs)} LEFT
            </span>
          </div>
          <p className="text-[11px] leading-snug text-titanium">
            Reconnect mobile data or Wi-Fi immediately to stay alive.
          </p>
          <button
            type="button"
            onClick={onRetryNow}
            className="touch-target flex w-full items-center justify-center gap-1.5 border border-crimson bg-obsidian px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:bg-crimson/20"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Now
          </button>
        </div>
      </div>
    );
  }

  if (showGpsOff) {
    const leftMs = gpsOffExpiresAtMs ? Math.max(0, gpsOffExpiresAtMs - tickNow) : 300_000;
    const critical = leftMs < 60_000;
    return (
      <div
        className={cn(
          'border-b-2 px-4 py-3 text-ink',
          critical
            ? 'border-crimson bg-crimson/20'
            : 'border-amber-signal bg-amber-signal/15'
        )}
      >
        <div className="mx-auto flex max-w-md flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span
              className={cn(
                'flex items-center gap-1.5 font-mono text-xs font-bold uppercase tracking-[0.14em]',
                critical ? 'text-crimson-bright' : 'text-amber-bright'
              )}
            >
              <MapPinOff className="h-4 w-4" />
              LOCATION OFF
            </span>
            <span className="tabular font-mono text-sm font-bold text-ink">
              {formatCountdown(leftMs)} LEFT
            </span>
          </div>
          <p className="text-[11px] leading-snug text-titanium">
            Turn on Device Location &amp; set browser permission to Allow, or you will be eliminated.
          </p>
          <p className="font-mono text-[9px] leading-snug text-muted">
            Android Chrome: Site settings → Location → Allow • iOS Safari: Settings → Privacy → Location Services → Safari → While Using
          </p>
          <button
            type="button"
            onClick={onRetryNow}
            className={cn(
              'touch-target flex w-full items-center justify-center gap-1.5 border bg-obsidian px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-ink',
              critical
                ? 'border-crimson hover:bg-crimson/20'
                : 'border-amber-signal hover:bg-amber-signal/20'
            )}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry GPS Now
          </button>
        </div>
      </div>
    );
  }

  return null;
}
