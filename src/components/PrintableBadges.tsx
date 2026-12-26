'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer } from 'lucide-react';
import { QR_PRINT_OPTIONS } from '@/lib/qr-utils';
import { cn } from '@/lib/cn';
import type { PrintableBadgeRecord } from '@/types/game';

interface PrintableBadgesProps {
  badges: PrintableBadgeRecord[];
}

/**
 * Pure helper guaranteeing Dual-Sided Numbered Bibs contain ZERO QR tokens
 * and ZERO private `claimCode`!
 */
export function buildDualBibView(badge: PrintableBadgeRecord): {
  publicCode: string;
  numeral: string;
  displayName: string;
  branch: string;
  year: string;
} {
  const num = String(badge.badgeNumber).padStart(3, '0');
  return {
    publicCode: badge.publicCode || `BLK-${num}`,
    numeral: num,
    displayName: badge.displayName,
    branch: badge.branch,
    year: badge.year,
  };
}

/**
 * Backward-compatible pure view export (zero QR / zero claimCode).
 */
export function buildBackPlacardView(badge: PrintableBadgeRecord) {
  return buildDualBibView(badge);
}

/**
 * A4 Print Studio:
 *  1. DUAL NUMBERED BIBS (1 player pair = FRONT + BACK per A4 sheet — ZERO QR, ZERO claimCode!)
 *  2. FRONT CLAIM SLIPS (8 per A4 — strictly for initial auditorium check-in claim code; NO passToken!)
 */
export function PrintableBadges({ badges }: PrintableBadgesProps) {
  const [sheetMode, setSheetMode] = useState<'DUAL_BIBS' | 'CLAIM_SLIPS'>('DUAL_BIBS');
  const [claimQrs, setClaimQrs] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    if (sheetMode !== 'CLAIM_SLIPS' || badges.length === 0) return;
    let active = true;
    setGenerating(true);
    Promise.all(
      badges.map(async (b) => [
        b.playerId,
        await QRCode.toDataURL(b.claimQrPayload, { ...QR_PRINT_OPTIONS, width: 240 }),
      ] as const)
    )
      .then((entries) => {
        if (active) setClaimQrs(Object.fromEntries(entries));
      })
      .finally(() => {
        if (active) setGenerating(false);
      });
    return () => {
      active = false;
    };
  }, [badges, sheetMode]);

  const slipPages: PrintableBadgeRecord[][] = [];
  for (let i = 0; i < badges.length; i += 8) {
    slipPages.push(badges.slice(i, i + 8));
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-col gap-2">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-ink">
            {sheetMode === 'DUAL_BIBS'
              ? `Dual-Sided Numbered Bibs (${badges.length} Players • 1 A4 Pair Each: FRONT + BACK • ZERO QR)`
              : `Check-In Claim Slips (${badges.length} • ${slipPages.length} A4 Page${slipPages.length === 1 ? '' : 's'}, 8/page)`}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSheetMode('DUAL_BIBS')}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
                sheetMode === 'DUAL_BIBS'
                  ? 'border-crimson bg-crimson/20 text-ink'
                  : 'border-hairline bg-carbon text-titanium hover:text-ink'
              )}
            >
              1. Dual Numbered Bibs (Front + Back)
            </button>
            <button
              type="button"
              onClick={() => setSheetMode('CLAIM_SLIPS')}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
                sheetMode === 'CLAIM_SLIPS'
                  ? 'border-emerald-signal bg-emerald-signal/20 text-emerald-bright'
                  : 'border-hairline bg-carbon text-titanium hover:text-ink'
              )}
            >
              2. Check-In Claim Slips (8/A4)
            </button>
          </div>
        </div>
        <button
          type="button"
          disabled={generating || badges.length === 0}
          onClick={() => window.print()}
          className="touch-target inline-flex items-center gap-2 bg-ink px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian hover:bg-titanium disabled:opacity-40"
        >
          <Printer className="h-4 w-4" />
          Print Current Sheet
        </button>
      </div>

      {/* ============ TEMPLATE 1: PAIRED DUAL-SIDED NUMBERED BIBS ============ */}
      {sheetMode === 'DUAL_BIBS' && (
        <div className="flex flex-col gap-6">
          {badges.map((raw) => {
            const b = buildDualBibView(raw);
            return (
              <div
                key={raw.playerId}
                className="print-page-break flex flex-col gap-4 border border-hairline bg-white p-4 text-[#09090B]"
              >
                {(['FRONT BIB', 'BACK BIB'] as const).map((side) => (
                  <div
                    key={side}
                    className="print-avoid-break relative flex flex-col items-center justify-between border-4 border-black bg-white px-8 py-5"
                    style={{ height: '132mm' }}
                  >
                    {/* 4 Corner Safety-Pin Crosshairs */}
                    <span className="pointer-events-none absolute left-2 top-2 font-mono text-sm leading-none text-black">
                      ⊕
                    </span>
                    <span className="pointer-events-none absolute right-2 top-2 font-mono text-sm leading-none text-black">
                      ⊕
                    </span>
                    <span className="pointer-events-none absolute bottom-2 left-2 font-mono text-sm leading-none text-black">
                      ⊕
                    </span>
                    <span className="pointer-events-none absolute bottom-2 right-2 font-mono text-sm leading-none text-black">
                      ⊕
                    </span>

                    <div className="flex w-full items-center justify-between border-b-2 border-black pb-2">
                      <span className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-black">
                        BLACKOUT // PRAVAH 2027
                      </span>
                      <span className="border border-black px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-black">
                        {side}
                      </span>
                    </div>

                    <div className="flex flex-1 flex-col items-center justify-center">
                      <p className="font-mono text-2xl font-black tracking-[0.22em] text-black/75">
                        {b.publicCode}
                      </p>
                      <p
                        className="tabular font-black leading-none tracking-tight text-black"
                        style={{ fontSize: '128px' }}
                      >
                        {b.numeral}
                      </p>
                    </div>

                    <div className="w-full border-t-2 border-black pt-2 text-center">
                      <p className="font-mono text-xs font-bold uppercase tracking-[0.16em] text-black">
                        {b.displayName} • {b.branch} {b.year} YR
                      </p>
                      <p className="mt-1 font-mono text-[7.5px] uppercase tracking-wider text-black/70">
                        Print on matte 250–300 GSM cardstock or matte laminate. Fasten both front and back visibly over outermost layer/backpack.
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {/* ============ TEMPLATE 2: POCKET CHECK-IN CLAIM SLIPS ============ */}
      {sheetMode === 'CLAIM_SLIPS' && (
        <div className="flex flex-col gap-6">
          {slipPages.map((pageSlips, pageIdx) => (
            <div
              key={pageIdx}
              className="print-page-break border border-hairline bg-white p-4 text-[#09090B]"
            >
              <div className="mb-2 flex items-center justify-between border-b border-black/20 pb-1 font-mono text-[8.5px] uppercase tracking-[0.2em] text-black/60">
                <span>PRIVATE CHECK-IN SLIP — KEEP IN POCKET</span>
                <span>SLIP SHEET {pageIdx + 1} / {slipPages.length}</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {pageSlips.map((b) => (
                  <div
                    key={b.playerId}
                    className="print-avoid-break flex items-center justify-between gap-2 border border-dashed border-black p-3"
                    style={{ minHeight: '60mm' }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-black/60">
                        BLACKOUT // CHECK-IN SLIP
                      </p>
                      <h4 className="mt-1 truncate text-sm font-bold text-black">
                        {b.displayName}
                      </h4>
                      <p className="font-mono text-[9px] text-black/70">
                        {b.publicCode || `BLK-${String(b.badgeNumber).padStart(3, '0')}`} • {b.branch} {b.year}
                      </p>
                      <div className="mt-2 border border-black bg-[#F4F4F5] px-2.5 py-1.5">
                        <p className="font-mono text-[7px] uppercase tracking-wider text-black/60">
                          PRIVATE CLAIM CODE
                        </p>
                        <p className="font-mono text-base font-black tracking-[0.26em] text-black">
                          {b.joinCode}
                        </p>
                      </div>
                      <p className="mt-1.5 text-[7px] leading-tight text-black/70">
                        Before you play: fasten FRONT &amp; BACK bibs visibly. In-app Photo-Tag only (3–10m, zero contact).
                      </p>
                    </div>
                    {claimQrs[b.playerId] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={claimQrs[b.playerId]}
                        alt={`Claim QR for ${b.displayName}`}
                        className="h-20 w-20 shrink-0 border border-black/30 bg-white p-0.5"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
