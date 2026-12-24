'use client';

import { AlertTriangle, Navigation } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { YellowZoneState } from '@/types/game';

interface YellowZoneEscapeBannerProps {
  yellowZone: YellowZoneState;
  nowMs: number;
}

/**
 * Top-docked urgent escape banner visible across BOTH `TARGET` and `RADAR` tabs
 * whenever a player enters an outer Yellow Warning Zone. Does NOT block the QR
 * scanner or prevent hunting! Flips to pulsing crimson inside the final 5 seconds.
 */
export function YellowZoneEscapeBanner({
  yellowZone,
  nowMs,
}: YellowZoneEscapeBannerProps) {
  if (!yellowZone.active) return null;

  const isFrozen = typeof yellowZone.frozenRemainingMs === 'number' && yellowZone.frozenRemainingMs > 0;
  const remainingMs = isFrozen
    ? yellowZone.frozenRemainingMs!
    : Math.max(0, yellowZone.expiresAtMs - nowMs);
  const totalMs = Math.max(1000, yellowZone.durationSeconds * 1000);
  const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
  const critical = !isFrozen && remainingMs <= 5000;

  return (
    <div
      className={cn(
        'sticky top-[56px] z-30 border px-4 py-3 text-ink transition-colors',
        critical
          ? 'animate-pulse border-crimson bg-crimson/25'
          : 'border-amber-signal bg-amber-signal/20'
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <AlertTriangle
            className={cn(
              'h-4 w-4 shrink-0',
              critical ? 'text-crimson-bright' : 'text-amber-bright'
            )}
          />
          <div>
            <p
              className={cn(
                'tabular font-mono text-sm font-bold uppercase tracking-[0.14em]',
                critical ? 'text-crimson-bright' : 'text-amber-bright'
              )}
            >
              {isFrozen
                ? `YELLOW PAUSED — ${(remainingMs / 1000).toFixed(1)}s`
                : `YELLOW ZONE — EXIT IN ${(remainingMs / 1000).toFixed(1)}s`}
            </p>
            <p className="font-mono text-[10px] uppercase tracking-wider text-ink/85">
              {yellowZone.sourceZoneType === 'PLAY_BOUNDARY'
                ? yellowZone.sourceZoneName
                : yellowZone.sourceZoneType === 'YELLOW_ZONE'
                  ? `Warning Zone: ${yellowZone.sourceZoneName}`
                  : `Buffer around ${yellowZone.sourceZoneName}`}
            </p>
          </div>
        </div>

        {yellowZone.escapeDistanceMeters !== null && yellowZone.escapeCardinal && (
          <div className="shrink-0 border border-ink/30 bg-obsidian/85 px-2.5 py-1.5 text-center">
            <div className="flex items-center justify-center gap-1 font-mono text-[10px] font-bold text-ink">
              <Navigation
                className="h-3 w-3 text-amber-bright"
                style={
                  yellowZone.escapeBearingDeg !== null
                    ? { transform: `rotate(${yellowZone.escapeBearingDeg}deg)` }
                    : undefined
                }
              />
              <span>
                ~{yellowZone.escapeDistanceMeters}m {yellowZone.escapeCardinal}
              </span>
            </div>
            <p className="font-mono text-[8px] uppercase tracking-wider text-muted">
              TO CLEAR
            </p>
          </div>
        )}
      </div>

      {/* Slim draining countdown progress bar */}
      <div className="mt-2.5 h-1.5 w-full overflow-hidden bg-obsidian/90">
        <div
          className={cn(
            'h-full transition-all duration-150',
            critical ? 'bg-crimson' : 'bg-amber-signal'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
