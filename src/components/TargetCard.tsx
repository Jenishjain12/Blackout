'use client';

import { motion, AnimatePresence } from 'framer-motion';
import { Radio, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { PlayerTargetView } from '@/types/game';
import { cn, formatTimeIST } from '@/lib/cn';

interface TargetCardProps {
  target: PlayerTargetView | null;
  phaseLabel?: string;
  isHeadStart?: boolean;
  onReportBadge?: () => void;
  reportDisabledReason?: string | null;
  className?: string;
}

/**
 * Primary Target Dossier Card for mobile `/play`.
 * Displays ONLY the player's current target — zero clues about their hunter.
 */
export function TargetCard({
  target,
  isHeadStart = false,
  onReportBadge,
  reportDisabledReason,
  className,
}: TargetCardProps) {
  if (!target) {
    return (
      <div
        className={cn(
          'relative border border-hairline bg-graphite p-6 text-center',
          className
        )}
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center border border-hairline bg-carbon">
          <ShieldCheck className="h-5 w-5 text-titanium" />
        </div>
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
          NO ACTIVE CONTRACT
        </p>
        <p className="mt-2 text-sm text-titanium">
          Stand by for coordinators to lock the closed target loop.
        </p>
      </div>
    );
  }

  if (target.sealed) {
    return (
      <div
        className={cn(
          'relative border border-amber-signal/60 bg-graphite p-6 text-center',
          className
        )}
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center border border-amber-signal bg-amber-signal/15">
          <ShieldCheck className="h-5 w-5 text-amber-bright" />
        </div>
        <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-amber-bright">
          {target.sealedLabel || 'NEW ROUND 2 CONTRACT SEALED — UNLOCKS AT DISPATCH'}
        </p>
        <p className="mt-2 text-xs text-muted">
          Relax inside the Safe House. Your fresh target dossier reveals the moment doors open.
        </p>
      </div>
    );
  }

  const ping = target.lastKnownPing;

  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={`${target.badgeNumber}-${target.displayName}`}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className={cn(
          'relative overflow-hidden border border-hairline bg-graphite',
          className
        )}
      >
        {/* Crisp crimson top hairline signal */}
        <div
          className={cn(
            'h-[2px] w-full',
            isHeadStart ? 'bg-amber-signal' : 'bg-crimson'
          )}
        />

        <div className="p-5 sm:p-6">
          {/* Header Row */}
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-muted">
              {isHeadStart ? 'ASSIGNED CONTRACT • LOCKED' : 'ACTIVE TARGET DOSSIER'}
            </span>
            <span className="tabular font-mono text-[11px] font-semibold text-titanium">
              {target.publicCode || `BLK-${String(target.badgeNumber).padStart(3, '0')}`}
            </span>
          </div>

          {/* Identity Block */}
          <div className="mt-5 flex items-center gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center border border-hairline-active bg-carbon font-mono text-xl font-bold tracking-wider text-ink">
              {target.avatarInitials}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-2xl font-bold tracking-tight text-ink sm:text-[28px]">
                {target.displayName}
              </h2>
              <p className="mt-1 font-mono text-xs uppercase tracking-wider text-titanium">
                {target.branch} • {target.year} YEAR
              </p>
            </div>
          </div>

          {/* Ping Status Strip */}
          <div className="mt-5 border-t border-hairline pt-4">
            {ping ? (
              <div className="flex items-start gap-2.5 border border-crimson/50 bg-crimson/10 px-3 py-2.5">
                <Radio className="mt-0.5 h-4 w-4 shrink-0 animate-pulse text-crimson-bright" />
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-crimson-bright">
                    EXPOSED — LAST SEEN: {ping.sectorName}
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-titanium">
                    Missed Blackout Wave check-in • Pinged {formatTimeIST(ping.pingedAtMs)} IST
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                  <span className="h-1.5 w-1.5 rounded-full bg-hairline-active" />
                  NO SECTOR PING
                </span>
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  SCAN FROM BEHIND • NO CONTACT
                </span>
              </div>
            )}
          </div>

          {/* Discreet confidential compliance report trigger */}
          {!isHeadStart && onReportBadge && (
            <div className="mt-3 flex justify-end border-t border-hairline/70 pt-3">
              <button
                type="button"
                disabled={Boolean(reportDisabledReason)}
                onClick={onReportBadge}
                className="inline-flex min-h-[36px] items-center gap-1.5 border border-hairline bg-obsidian px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-titanium transition hover:border-amber-signal/60 hover:text-amber-bright disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShieldAlert className="h-3 w-3" />
                {reportDisabledReason || 'Report Hidden Back QR'}
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
