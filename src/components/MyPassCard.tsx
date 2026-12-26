'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { CheckCircle2, Lock, QrCode } from 'lucide-react';
import { QR_PRINT_OPTIONS } from '@/lib/qr-utils';
import { cn, formatTimeIST } from '@/lib/cn';
import type { PlayerPrivatePassView } from '@/types/game';

interface MyPassCardProps {
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  pass: PlayerPrivatePassView | null | undefined;
  nowMs: number;
}

export function MyPassCard({
  publicCode,
  displayName,
  branch,
  year,
  pass,
  nowMs,
}: MyPassCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!pass?.qrPayload) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(pass.qrPayload, {
      ...QR_PRINT_OPTIONS,
      width: 360,
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pass?.qrPayload]);

  if (!pass) {
    return (
      <div className="border border-hairline bg-graphite p-6 text-center">
        <QrCode className="mx-auto h-8 w-8 text-muted" />
        <p className="mt-3 font-mono text-xs uppercase tracking-[0.16em] text-ink">
          Pass Generating...
        </p>
        <p className="mt-1 text-xs text-muted">
          If this persists, ask Event Control to run Backfill Missing Pass Tokens.
        </p>
      </div>
    );
  }

  const allUsed =
    pass.redemptionMode === 'COMBINED_SINGLE_SCAN'
      ? Boolean(pass.refreshmentRedeemedAt || pass.jammingRedeemedAt)
      : Boolean(pass.refreshmentRedeemedAt && pass.jammingRedeemedAt);

  return (
    <section className="flex flex-col gap-3">
      {/* Live-screen bar deterring static screenshots while keeping indoor readability */}
      <div className="flex items-center justify-between border border-amber-signal/50 bg-amber-signal/10 px-3 py-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-amber-bright">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-signal motion-safe:animate-pulse" />
          LIVE • {formatTimeIST(nowMs)}
        </span>
        <span>{pass.passOpen ? 'DESK OPEN' : 'DESK STANDBY'}</span>
      </div>

      {/* Pure crisp white digital pass card for dark auditorium scanning */}
      <div
        className={cn(
          'relative overflow-hidden border-2 bg-white p-5 text-[#09090B] transition',
          allUsed
            ? 'border-zinc-400 opacity-75'
            : 'border-white motion-safe:ring-2 motion-safe:ring-amber-signal/60'
        )}
      >
        <div className="border-b-2 border-black pb-3 text-center">
          <p className="font-mono text-[10px] font-bold uppercase tracking-[0.26em] text-black/70">
            BLACKOUT // SAFE HOUSE PASS
          </p>
          <p className="mt-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-black">
            {pass.venueLabel || 'Gyanmandir Auditorium'}
          </p>
          <p className="tabular mt-2 font-mono text-3xl font-bold tracking-wider text-black">
            {publicCode}
          </p>
          <p className="text-sm font-bold text-black">{displayName}</p>
          <p className="font-mono text-[10px] uppercase text-black/70">
            {branch} • {year} • PASS v{pass.passVersion}
          </p>
        </div>

        <div className="relative my-4 flex items-center justify-center">
          {!pass.eligible ? (
            <div className="flex h-56 w-56 flex-col items-center justify-center border-2 border-dashed border-red-600 bg-red-50 p-4 text-center">
              <Lock className="h-8 w-8 text-red-600" />
              <p className="mt-2 font-mono text-xs font-bold uppercase text-red-700">
                Pass Restricted
              </p>
              <p className="mt-1 text-[11px] text-red-800">
                See Event Control for eligibility review.
              </p>
            </div>
          ) : qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`Safe House Pass QR for ${publicCode}`}
              className="h-56 w-56 select-none object-contain"
            />
          ) : (
            <div className="h-56 w-56 animate-pulse bg-zinc-200" />
          )}

          {allUsed && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="-rotate-12 border-4 border-[#DC2626] bg-white/90 px-6 py-2 font-mono text-4xl font-black uppercase tracking-[0.22em] text-[#DC2626]">
                USED
              </span>
            </div>
          )}
        </div>

        {/* Real-time redemption status pills */}
        <div className="grid grid-cols-1 gap-2 border-t-2 border-black pt-3 sm:grid-cols-2">
          <div
            className={cn(
              'flex items-center justify-between border px-3 py-2 font-mono text-[10px] font-bold uppercase',
              pass.refreshmentRedeemedAt
                ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                : 'border-black/30 bg-zinc-100 text-black'
            )}
          >
            <span>REFRESHMENT</span>
            {pass.refreshmentRedeemedAt ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" />
                CLAIMED {formatTimeIST(pass.refreshmentRedeemedAt)}
              </span>
            ) : (
              <span>READY</span>
            )}
          </div>
          <div
            className={cn(
              'flex items-center justify-between border px-3 py-2 font-mono text-[10px] font-bold uppercase',
              pass.jammingRedeemedAt
                ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                : 'border-black/30 bg-zinc-100 text-black'
            )}
          >
            <span>JAMMING ENTRY</span>
            {pass.jammingRedeemedAt ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" />
                ENTERED {formatTimeIST(pass.jammingRedeemedAt)}
              </span>
            ) : (
              <span>READY</span>
            )}
          </div>
        </div>
      </div>

      <p className="text-center font-mono text-[10px] uppercase tracking-wider text-muted">
        Show this screen at the Gyanmandir desk. Do not screenshot or share.
      </p>
    </section>
  );
}
