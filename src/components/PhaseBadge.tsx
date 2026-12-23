'use client';

import type { GamePhase } from '@/types/game';
import { PHASE_SHORT_LABELS } from '@/lib/constants';
import { cn } from '@/lib/cn';

interface PhaseBadgeProps {
  phase: GamePhase;
  waveActive?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function PhaseBadge({
  phase,
  waveActive = false,
  size = 'sm',
  className,
}: PhaseBadgeProps) {
  let dotColor = 'bg-titanium';
  let borderColor = 'border-hairline';
  let textColor = 'text-ink';
  let label = PHASE_SHORT_LABELS[phase];

  if (waveActive && phase !== 'ENDED' && phase !== 'PAUSED') {
    dotColor = 'bg-amber-signal animate-pulse';
    borderColor = 'border-amber-signal/60';
    textColor = 'text-amber-bright';
    label = 'BLACKOUT WAVE';
  } else if (phase === 'OPEN_HUNT') {
    dotColor = 'bg-emerald-signal';
    borderColor = 'border-emerald-signal/50';
    textColor = 'text-emerald-bright';
  } else if (phase === 'FINALE_1V1') {
    dotColor = 'bg-crimson-bright animate-pulse';
    borderColor = 'border-crimson/70';
    textColor = 'text-crimson-bright';
  } else if (phase === 'SHRINKING_ZONE' || phase === 'PAUSED') {
    dotColor = 'bg-amber-signal';
    borderColor = 'border-amber-signal/60';
    textColor = 'text-amber-bright';
  } else if (phase === 'ENDED') {
    dotColor = 'bg-muted';
    borderColor = 'border-hairline-active';
    textColor = 'text-titanium';
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 border bg-graphite font-mono font-semibold uppercase tracking-[0.14em]',
        borderColor,
        textColor,
        size === 'sm' && 'px-2.5 py-1 text-[10px]',
        size === 'md' && 'px-3 py-1.5 text-xs',
        size === 'lg' && 'px-4 py-2 text-sm',
        className
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', dotColor)} />
      {label}
    </span>
  );
}
