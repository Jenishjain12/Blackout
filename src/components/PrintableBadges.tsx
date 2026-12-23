'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer } from 'lucide-react';
import { QR_PRINT_OPTIONS } from '@/lib/qr-utils';
import { cn } from '@/lib/cn';
import type { PrintableBadgeRecord } from '@/types/game';

interface RenderedBadge extends PrintableBadgeRecord {
  claimQrDataUrl: string;
  tagQrDataUrl: string;
}

interface PrintableBadgesProps {
  badges: PrintableBadgeRecord[];
}

/**
 * Pure helper verifying back-mounted placard data excludes private claimCode.
 */
export function buildBackPlacardView(badge: PrintableBadgeRecord): {
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  badgeVersion: number;
  tagQrPayload: string;
  backupCode: string;
} {
  return {
    publicCode: badge.publicCode || `BLK-${String(badge.badgeNumber).padStart(3, '0')}`,
    displayName: badge.displayName,
    branch: badge.branch,
    year: badge.year,
    badgeVersion: badge.badgeVersion ?? 1,
    tagQrPayload: badge.tagQrPayload,
    backupCode: badge.backupCode,
  };
}

/**
 * A4 Print Studio for Back-Mounted QR Placards (Marathon-Bib Style) + Separate Claim Slips:
 *  1. BACK PLACARDS (2 per A4, ~A5 each): ~10–12cm errorCorrectionLevel:'H' QR, public BLK-XXX,
 *     compact 4-digit code pill underneath, 4 safety-pin crosshairs (⊕), ZERO claimCode!
 *  2. FRONT CLAIM SLIPS (8 per A4): 6-char Join Code + Claim QR + micro-rules so players
 *     never peek at their own back placard on check-in day.
 */
export function PrintableBadges({ badges }: PrintableBadgesProps) {
  const [rendered, setRendered] = useState<RenderedBadge[]>([]);
  const [generating, setGenerating] = useState(false);
  const [sheetMode, setSheetMode] = useState<'BACK_BIBS' | 'CLAIM_SLIPS'>('BACK_BIBS');

  useEffect(() => {
    let active = true;
    const build = async () => {
      setGenerating(true);
      const out: RenderedBadge[] = [];
      for (const b of badges) {
        const [claimQrDataUrl, tagQrDataUrl] = await Promise.all([
          QRCode.toDataURL(b.claimQrPayload, {
            ...QR_PRINT_OPTIONS,
            width: 240,
          }),
          QRCode.toDataURL(b.tagQrPayload, {
            ...QR_PRINT_OPTIONS,
            width: 600,
          }),
        ]);
        out.push({ ...b, claimQrDataUrl, tagQrDataUrl });
      }
      if (active) {
        setRendered(out);
        setGenerating(false);
      }
    };
    if (badges.length > 0) void build();
    else setRendered([]);
    return () => {
      active = false;
    };
  }, [badges]);

  const bibPages: RenderedBadge[][] = [];
  for (let i = 0; i < rendered.length; i += 2) {
    bibPages.push(rendered.slice(i, i + 2));
  }

  const slipPages: RenderedBadge[][] = [];
  for (let i = 0; i < rendered.length; i += 8) {
    slipPages.push(rendered.slice(i, i + 8));
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-col gap-2">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-ink">
            {sheetMode === 'BACK_BIBS'
              ? `Back-Mounted QR Placards (${badges.length} • ${bibPages.length} A4 Page${bibPages.length === 1 ? '' : 's'}, 2/page)`
              : `Front Claim / Check-In Slips (${badges.length} • ${slipPages.length} A4 Page${slipPages.length === 1 ? '' : 's'}, 8/page)`}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSheetMode('BACK_BIBS')}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
                sheetMode === 'BACK_BIBS'
                  ? 'border-crimson bg-crimson/20 text-ink'
                  : 'border-hairline bg-carbon text-titanium hover:text-ink'
              )}
            >
              1. Back Placards (2/A4 • A5 Bib)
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
              2. Front Claim Slips (8/A4)
            </button>
          </div>
        </div>
        <button
          type="button"
          disabled={generating || rendered.length === 0}
          onClick={() => window.print()}
          className="touch-target inline-flex items-center gap-2 bg-ink px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian transition hover:bg-titanium disabled:opacity-40"
        >
          <Printer className="h-4 w-4" />
          Print Current Sheet
        </button>
      </div>

      {generating && (
        <p className="no-print font-mono text-xs text-titanium">
          Generating high-DPI matte QR placards...
        </p>
      )}

      {/* ============ TEMPLATE 1: BACK-MOUNTED A5 QR PLACARDS (2 PER A4) ============ */}
      {sheetMode === 'BACK_BIBS' && (
        <div className="flex flex-col gap-6">
          {bibPages.map((pageBibs, pageIdx) => (
            <div
              key={pageIdx}
              className="print-page-break border border-hairline bg-white p-4 text-[#09090B]"
            >
              <div className="mb-2 flex items-center justify-between border-b border-black/20 pb-1 font-mono text-[8.5px] uppercase tracking-[0.2em] text-black/60">
                <span>BLACKOUT // PRAVAH 2027 • SKIT JAIPUR</span>
                <span>
                  BACK PLACARD SHEET {pageIdx + 1} / {bibPages.length} — CUT ON SOLID LINE
                </span>
              </div>

              <div className="flex flex-col gap-4">
                {pageBibs.map((raw) => {
                  const b = buildBackPlacardView(raw);
                  return (
                    <div
                      key={raw.playerId}
                      className="print-avoid-break relative flex flex-col items-center justify-between border-2 border-black bg-white px-6 py-4"
                      style={{ height: '130mm' }}
                    >
                      {/* 4 Corner Safety-Pin Crosshairs */}
                      <span className="pointer-events-none absolute left-2 top-2 font-mono text-sm leading-none text-black/60">
                        ⊕
                      </span>
                      <span className="pointer-events-none absolute right-2 top-2 font-mono text-sm leading-none text-black/60">
                        ⊕
                      </span>
                      <span className="pointer-events-none absolute bottom-2 left-2 font-mono text-sm leading-none text-black/60">
                        ⊕
                      </span>
                      <span className="pointer-events-none absolute bottom-2 right-2 font-mono text-sm leading-none text-black/60">
                        ⊕
                      </span>

                      {/* Header */}
                      <div className="flex w-full items-center justify-between border-b-2 border-black pb-1.5">
                        <span className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-black">
                          BLACKOUT // PRAVAH 2027
                        </span>
                        <span className="font-mono text-2xl font-black tracking-tight text-black">
                          {b.publicCode}
                          {b.badgeVersion > 1 ? ` v${b.badgeVersion}` : ''}
                        </span>
                      </div>

                      {/* Subtle Player Name (for Marshal swap check — zero claimCode!) */}
                      <p className="mt-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-black/75">
                        {b.displayName} • {b.branch} {b.year} YR
                      </p>

                      {/* Giant 10–12cm Scannable Back QR */}
                      <div className="my-2 flex items-center justify-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={raw.tagQrDataUrl}
                          alt={`Back QR for ${b.publicCode}`}
                          className="border border-black bg-white"
                          style={{ width: '92mm', height: '92mm', maxWidth: '100%' }}
                        />
                      </div>

                      {/* Compact 4-digit fallback code pill underneath */}
                      <div className="flex w-full items-center justify-center gap-3 border-t border-black/30 pt-2">
                        <span className="border border-black bg-[#F4F4F5] px-4 py-1 font-mono text-sm font-bold tracking-[0.28em] text-black">
                          CODE: {b.backupCode}
                        </span>
                      </div>

                      <p className="mt-1 text-center font-mono text-[7.5px] uppercase tracking-wider text-black/65">
                        Print on matte cardstock or use matte lamination (avoid glossy tape over QR). Pin flat to outermost upper back or back of backpack.
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ============ TEMPLATE 2: COMPACT FRONT CLAIM SLIPS (8 PER A4) ============ */}
      {sheetMode === 'CLAIM_SLIPS' && (
        <div className="flex flex-col gap-6">
          {slipPages.map((pageSlips, pageIdx) => (
            <div
              key={pageIdx}
              className="print-page-break border border-hairline bg-white p-4 text-[#09090B]"
            >
              <div className="mb-2 flex items-center justify-between border-b border-black/20 pb-1 font-mono text-[8.5px] uppercase tracking-[0.2em] text-black/60">
                <span>PRIVATE CHECK-IN SLIP — KEEP IN POCKET</span>
                <span>
                  SLIP SHEET {pageIdx + 1} / {slipPages.length}
                </span>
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
                        BLACKOUT // FRONT CLAIM SLIP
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
                        Pin A5 QR flat on upper back or backpack. No running, contact, wall-pinning, or glossy tape.
                      </p>
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={b.claimQrDataUrl}
                      alt={`Claim QR for ${b.displayName}`}
                      className="h-20 w-20 shrink-0 border border-black/30 bg-white p-0.5"
                    />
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
