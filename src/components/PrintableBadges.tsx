'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer } from 'lucide-react';
import { QR_PRINT_OPTIONS } from '@/lib/qr-utils';
import type { PrintableBadgeRecord } from '@/types/game';

interface RenderedBadge extends PrintableBadgeRecord {
  claimQrDataUrl: string;
  tagQrDataUrl: string;
}

interface PrintableBadgesProps {
  badges: PrintableBadgeRecord[];
}

/**
 * A4 Print Studio for Foldable QR Badges & Wristband Inserts.
 * 6 foldable cards per A4 page with dashed cut lines and center fold crease:
 *  - LEFT / FRONT: Public Name, Badge #, Branch/Year, 6-char Join Code + Claim QR
 *  - RIGHT / HIDDEN FLAP: Secret Tag QR + 4-digit Backup Code (folded inward!)
 */
export function PrintableBadges({ badges }: PrintableBadgesProps) {
  const [rendered, setRendered] = useState<RenderedBadge[]>([]);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    let active = true;
    const build = async () => {
      setGenerating(true);
      const out: RenderedBadge[] = [];
      for (const b of badges) {
        const [claimQrDataUrl, tagQrDataUrl] = await Promise.all([
          QRCode.toDataURL(b.claimQrPayload, {
            ...QR_PRINT_OPTIONS,
            width: 260,
          }),
          QRCode.toDataURL(b.tagQrPayload, {
            ...QR_PRINT_OPTIONS,
            width: 320,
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

  // Paginate 6 foldable badges per A4 sheet
  const pages: RenderedBadge[][] = [];
  for (let i = 0; i < rendered.length; i += 6) {
    pages.push(rendered.slice(i, i + 6));
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-ink">
            Foldable QR Badges ({badges.length} Players • {pages.length} A4 Page{pages.length === 1 ? '' : 's'})
          </p>
          <p className="mt-1 text-xs text-muted">
            Cut along outer solid border, fold down center dashed crease so the Target QR & 4-digit backup code stay hidden inside.
          </p>
        </div>
        <button
          type="button"
          disabled={generating || rendered.length === 0}
          onClick={() => window.print()}
          className="touch-target inline-flex items-center gap-2 bg-ink px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian transition hover:bg-titanium disabled:opacity-40"
        >
          <Printer className="h-4 w-4" />
          Print A4 Badges
        </button>
      </div>

      {generating && (
        <p className="no-print font-mono text-xs text-titanium">
          Generating high-DPI QR codes...
        </p>
      )}

      {/* Printable A4 sheets (previewed cleanly on screen and printed white-on-black) */}
      <div className="flex flex-col gap-6">
        {pages.map((pageBadges, pageIdx) => (
          <div
            key={pageIdx}
            className="print-page-break border border-hairline bg-white p-4 text-[#09090B]"
          >
            <div className="mb-2 flex items-center justify-between border-b border-black/20 pb-1 font-mono text-[9px] uppercase tracking-[0.2em] text-black/60">
              <span>BLACKOUT // PRAVAH 2027 • SKIT JAIPUR</span>
              <span>
                BADGE SHEET {pageIdx + 1} / {pages.length} — FOLD ALONG DASHED LINE
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {pageBadges.map((badge) => (
                <div
                  key={badge.playerId}
                  className="print-avoid-break grid grid-cols-2 border border-black"
                  style={{ minHeight: '82mm' }}
                >
                  {/* FRONT FACE: Public identity + Claim Code */}
                  <div className="flex flex-col justify-between border-r border-dashed border-black p-3">
                    <div>
                      <div className="flex items-center justify-between text-[8px] font-mono font-bold uppercase tracking-[0.16em]">
                        <span>BLACKOUT • 2027</span>
                        <span>
                          {badge.publicCode || `BLK-${String(badge.badgeNumber).padStart(3, '0')}`}
                          {(badge.badgeVersion ?? 1) > 1 ? ` v${badge.badgeVersion}` : ''}
                        </span>
                      </div>
                      <h4 className="mt-2 text-sm font-bold leading-tight text-black">
                        {badge.displayName}
                      </h4>
                      <p className="mt-0.5 font-mono text-[9px] uppercase text-black/70">
                        {badge.branch} • {badge.year} YR
                      </p>
                      {badge.rollOrRegNo && (
                        <p className="font-mono text-[8px] text-black/50">
                          {badge.rollOrRegNo}
                        </p>
                      )}
                    </div>

                    <div className="mt-2 flex items-center gap-2 border-t border-black/15 pt-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={badge.claimQrDataUrl}
                        alt={`Claim QR for ${badge.displayName}`}
                        className="h-14 w-14 border border-black/20"
                      />
                      <div className="min-w-0">
                        <p className="font-mono text-[7px] uppercase tracking-wider text-black/60">
                          JOIN CODE
                        </p>
                        <p className="font-mono text-xs font-bold tracking-[0.18em] text-black">
                          {badge.joinCode}
                        </p>
                        <p className="mt-0.5 text-[7px] leading-tight text-black/60">
                          Front face • Visible
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* INSIDE HIDDEN FLAP: Secret Elimination QR + 4-Digit Backup Code */}
                  <div className="flex flex-col items-center justify-between bg-[#F4F4F5] p-3 text-center">
                    <p className="font-mono text-[7px] font-bold uppercase tracking-[0.2em] text-[#DC2626]">
                      KEEP FOLDED • TAG SECRET
                    </p>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={badge.tagQrDataUrl}
                      alt={`Elimination QR for ${badge.displayName}`}
                      className="h-24 w-24 border border-black bg-white p-0.5"
                    />
                    <div className="w-full border border-black bg-white py-1">
                      <p className="font-mono text-[7px] uppercase tracking-[0.18em] text-black/60">
                        BACKUP CODE
                      </p>
                      <p className="font-mono text-base font-bold tracking-[0.35em] text-black">
                        {badge.backupCode}
                      </p>
                    </div>
                    <p className="text-[6.5px] font-mono uppercase tracking-wider text-black/60">
                      NO RUNNING • NO CONTACT
                    </p>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 border-t border-black/20 pt-1 text-center font-mono text-[7px] text-black/65">
              Print on matte cardstock or use matte lamination — avoid glossy tape over the QR box. If a badge becomes unreadable, request a free Marshal reprint immediately.
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
