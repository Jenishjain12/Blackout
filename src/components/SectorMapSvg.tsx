'use client';

import type { SectorDoc } from '@/types/game';
import { cn } from '@/lib/cn';

interface SectorMapSvgProps {
  sectors: SectorDoc[];
  highlightSectorId?: string | null;
  pingSectorId?: string | null;
  lastEventSectorId?: string | null;
  lastEventAtMs?: number | null;
  nowMs?: number;
  compact?: boolean;
  onSelectSector?: (sector: SectorDoc) => void;
  className?: string;
}

/**
 * Pure SVG schematic map of campus outdoor sectors (1000x600 coordinate space).
 * Zero external map API keys required. Designed for noon sunlight contrast on mobile
 * and 30-foot legibility on a 16:9 LED screen.
 */
export function SectorMapSvg({
  sectors,
  highlightSectorId,
  pingSectorId,
  lastEventSectorId,
  lastEventAtMs,
  nowMs = 0,
  compact = false,
  onSelectSector,
  className,
}: SectorMapSvgProps) {
  const showRippleForSector = (sector: SectorDoc): boolean => {
    if (pingSectorId && sector.id === pingSectorId) return true;
    const recentTs = sector.lastEliminationAtMs ?? (sector.id === lastEventSectorId ? lastEventAtMs : null);
    if (recentTs && nowMs - recentTs < 45_000) return true;
    return false;
  };

  return (
    <div
      className={cn(
        'relative overflow-hidden border border-hairline bg-obsidian',
        className
      )}
    >
      {/* Corner HUD ticks */}
      <div className="pointer-events-none absolute left-2 top-2 z-10 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        <span className="inline-block h-1.5 w-1.5 bg-emerald-signal" />
        <span>SKIT CAMPUS SCHEMATIC // OUTDOOR SECTORS</span>
      </div>
      {!compact && (
        <div className="pointer-events-none absolute right-2 top-2 z-10 hidden items-center gap-3 font-mono text-[10px] uppercase tracking-wider text-muted sm:flex">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 border border-hairline-active bg-graphite" />
            ACTIVE
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 border border-amber-signal bg-amber-signal/20" />
            CLOSING
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 border border-crimson bg-crimson/20" />
            LOCKED
          </span>
        </div>
      )}

      <svg
        viewBox="0 0 1000 600"
        className="block h-full w-full select-none"
        role="img"
        aria-label="Campus sector status map"
      >
        <defs>
          <pattern
            id="blackout-grid"
            width="40"
            height="40"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="#18181B"
              strokeWidth="1"
            />
          </pattern>
          <pattern
            id="locked-hatch"
            width="12"
            height="12"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="12"
              stroke="#DC2626"
              strokeWidth="1.5"
              strokeOpacity="0.35"
            />
          </pattern>
        </defs>

        {/* Background Grid */}
        <rect x="0" y="0" width="1000" height="600" fill="#09090B" />
        <rect x="0" y="0" width="1000" height="600" fill="url(#blackout-grid)" />

        {/* Subtle outer perimeter boundary */}
        <rect
          x="32"
          y="30"
          width="936"
          height="540"
          fill="none"
          stroke="#27272A"
          strokeWidth="1"
          strokeDasharray="6 6"
        />

        {/* Safe Zone indicator legend tag (bottom) */}
        <text
          x="50"
          y="584"
          fill="#71717A"
          fontSize="11"
          fontFamily="var(--font-jetbrains-mono), monospace"
          letterSpacing="1.8"
        >
          SAFE ZONES: CLASSROOMS • LABS • GYANDAN LIBRARY • WASHROOMS • ADMIN
        </text>
        <text
          x="950"
          y="584"
          textAnchor="end"
          fill="#52525B"
          fontSize="11"
          fontFamily="var(--font-jetbrains-mono), monospace"
          letterSpacing="1.5"
        >
          N ↑
        </text>

        {/* Render each outdoor sector */}
        {sectors.map((sector) => {
          const { x, y, w, h } = sector.mapGrid;
          const cx = x + w / 2;
          const cy = y + h / 2;
          const isHighlighted = highlightSectorId === sector.id;
          const isPinged = pingSectorId === sector.id;
          const rippleActive = showRippleForSector(sector);

          let fill = '#111114';
          let stroke = '#3F3F46';
          let textColor = '#F4F4F5';
          let statusColor = '#A1A1AA';
          let strokeDash = '';

          if (sector.status === 'CLOSING_SOON') {
            fill = 'rgba(217, 119, 6, 0.12)';
            stroke = '#D97706';
            statusColor = '#F59E0B';
            strokeDash = '8 4';
          } else if (sector.status === 'LOCKED') {
            fill = 'url(#locked-hatch)';
            stroke = '#7F1D1D';
            textColor = '#71717A';
            statusColor = '#EF4444';
          } else if (sector.isCentralHub) {
            fill = '#141418';
            stroke = '#52525B';
          }

          if (isPinged) {
            stroke = '#EF4444';
            fill = 'rgba(220, 38, 38, 0.14)';
          } else if (isHighlighted) {
            stroke = '#10B981';
          }

          return (
            <g
              key={sector.id}
              onClick={onSelectSector ? () => onSelectSector(sector) : undefined}
              className={onSelectSector ? 'cursor-pointer' : undefined}
            >
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                fill={fill}
                stroke={stroke}
                strokeWidth={isPinged || isHighlighted ? 2.5 : sector.isCentralHub ? 2 : 1.25}
                strokeDasharray={strokeDash || undefined}
                rx="2"
              />

              {/* Central hub inner rangefinder reticle */}
              {sector.isCentralHub && (
                <>
                  <circle
                    cx={cx}
                    cy={cy}
                    r="54"
                    fill="none"
                    stroke="#27272A"
                    strokeWidth="1"
                    strokeDasharray="3 5"
                  />
                  <circle cx={cx} cy={cy} r="2.5" fill="#71717A" />
                </>
              )}

              {/* Subtle ping ripple animation for recent eliminations / target exposure */}
              {rippleActive && (
                <>
                  <circle
                    cx={cx}
                    cy={cy}
                    r="16"
                    fill="none"
                    stroke="#EF4444"
                    strokeWidth="2"
                    opacity="0.8"
                  >
                    <animate
                      attributeName="r"
                      from="12"
                      to="68"
                      dur="2.2s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="opacity"
                      from="0.85"
                      to="0"
                      dur="2.2s"
                      repeatCount="indefinite"
                    />
                  </circle>
                  <circle cx={cx} cy={cy} r="5" fill="#EF4444" />
                </>
              )}

              {/* Short tactical code */}
              <text
                x={x + 14}
                y={y + 24}
                fill={isPinged ? '#EF4444' : statusColor}
                fontSize={compact ? '13' : '12'}
                fontWeight="600"
                fontFamily="var(--font-jetbrains-mono), monospace"
                letterSpacing="1.6"
              >
                {sector.shortCode}
                {sector.isCentralHub ? ' • HUB' : ''}
              </text>

              {/* Status badge top-right */}
              <text
                x={x + w - 14}
                y={y + 24}
                textAnchor="end"
                fill={statusColor}
                fontSize="11"
                fontWeight="500"
                fontFamily="var(--font-jetbrains-mono), monospace"
                letterSpacing="1.2"
              >
                {isPinged
                  ? 'TARGET PING'
                  : sector.status === 'CLOSING_SOON'
                    ? 'CLOSING'
                    : sector.status}
              </text>

              {/* Sector name centered */}
              <text
                x={cx}
                y={cy + 4}
                textAnchor="middle"
                fill={textColor}
                fontSize={compact ? '19' : w >= 500 ? '24' : '19'}
                fontWeight="600"
                fontFamily="var(--font-space-grotesk), sans-serif"
                letterSpacing="-0.4"
              >
                {sector.name}
              </text>

              {isHighlighted && (
                <text
                  x={cx}
                  y={cy + 28}
                  textAnchor="middle"
                  fill="#10B981"
                  fontSize="11"
                  fontFamily="var(--font-jetbrains-mono), monospace"
                  letterSpacing="1.8"
                >
                  YOU ARE HERE
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
