'use client';

import { useEffect, useState } from 'react';
import {
  subscribeVisualPulse,
  type VisualPulseEvent,
} from '@/lib/player-sensory';
import { cn } from '@/lib/cn';

const EDGE_CLASSES: Record<VisualPulseEvent['color'], string> = {
  AMBER: 'shadow-[inset_0_0_0_3px_rgba(217,119,6,0.9),inset_0_0_55px_rgba(217,119,6,0.32)]',
  CRIMSON: 'shadow-[inset_0_0_0_3px_rgba(220,38,38,0.95),inset_0_0_65px_rgba(220,38,38,0.38)]',
  EMERALD: 'shadow-[inset_0_0_0_3px_rgba(16,185,129,0.9),inset_0_0_50px_rgba(16,185,129,0.3)]',
  TITANIUM: 'shadow-[inset_0_0_0_2px_rgba(244,244,245,0.65),inset_0_0_40px_rgba(161,161,170,0.22)]',
  OBSIDIAN: 'shadow-[inset_0_0_0_3px_rgba(9,9,11,0.95),inset_0_0_110px_rgba(9,9,11,0.88)]',
};

const LABEL_CLASSES: Record<VisualPulseEvent['color'], string> = {
  AMBER: 'border-amber-signal bg-obsidian/95 text-amber-bright',
  CRIMSON: 'border-crimson bg-obsidian/95 text-crimson-bright',
  EMERALD: 'border-emerald-signal bg-obsidian/95 text-emerald-bright',
  TITANIUM: 'border-hairline-active bg-obsidian/95 text-ink',
  OBSIDIAN: 'border-hairline-active bg-obsidian/95 text-titanium',
};

/**
 * Zero-layout-shift, pointer-events-none screen-edge visual pulse overlay.
 * Automatically respects `prefers-reduced-motion: reduce` with a calm border fade.
 */
export function ScreenEdgePulse() {
  const [pulse, setPulse] = useState<VisualPulseEvent | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeVisualPulse((ev) => {
      setPulse(ev);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setPulse((curr) => (curr?.id === ev.id ? null : curr));
      }, reducedMotion ? 420 : ev.durationMs);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [reducedMotion]);

  if (!pulse) return null;

  return (
    <div
      key={pulse.id}
      aria-hidden="true"
      className={cn(
        'pointer-events-none fixed inset-0 z-40 transition-opacity',
        reducedMotion ? 'duration-300' : 'duration-200',
        EDGE_CLASSES[pulse.color]
      )}
    >
      {pulse.label && (
        <div className="absolute inset-x-0 top-16 flex justify-center px-4">
          <span
            className={cn(
              'border px-3.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.24em]',
              LABEL_CLASSES[pulse.color]
            )}
          >
            {pulse.label}
          </span>
        </div>
      )}
    </div>
  );
}
