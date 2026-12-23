'use client';

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, Pause, Play, Trophy } from 'lucide-react';
import type { CeremonySlide } from '@/types/game';

interface AwardsCeremonyOverlayProps {
  active: boolean;
  slides: CeremonySlide[];
  onClose?: () => void;
}

/**
 * Full-screen theatrical 6-slide LED Awards Ceremony Carousel for `/display`.
 * Operator controls: ArrowRight / ArrowLeft step slides, Space toggles 8s auto-advance.
 */
export function AwardsCeremonyOverlay({
  active,
  slides,
}: AwardsCeremonyOverlayProps) {
  const [index, setIndex] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);

  useEffect(() => {
    if (!active) return;
    setIndex(0);
  }, [active]);

  useEffect(() => {
    if (!active || slides.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setIndex((i) => (i + 1) % slides.length);
      } else if (e.key === 'ArrowLeft') {
        setIndex((i) => (i - 1 + slides.length) % slides.length);
      } else if (e.key === ' ') {
        e.preventDefault();
        setAutoPlay((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, slides.length]);

  useEffect(() => {
    if (!active || !autoPlay || slides.length <= 1) return;
    const id = setInterval(() => {
      setIndex((i) => (i + 1) % slides.length);
    }, 8000);
    return () => clearInterval(id);
  }, [active, autoPlay, slides.length]);

  if (!active || slides.length === 0) return null;
  const slide = slides[index % slides.length];

  return (
    <div className="bg-tactical-grid fixed inset-0 z-[60] flex flex-col justify-between bg-obsidian p-10 text-ink">
      {/* Top Progress Strip */}
      <div className="flex items-center justify-between font-mono text-xs uppercase tracking-[0.26em] text-muted">
        <span className="flex items-center gap-2 text-ink">
          <Trophy className="h-4 w-4 text-amber-bright" />
          BLACKOUT // PRAVAH 2027 AWARDS CEREMONY
        </span>
        <span className="tabular text-titanium">
          {index + 1} / {slides.length}
        </span>
      </div>

      {/* Center Theatrical Slide */}
      <AnimatePresence mode="wait">
        <motion.div
          key={slide.awardId}
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -24 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="mx-auto flex w-full max-w-4xl flex-col items-center text-center"
        >
          <div
            className="mb-6 h-[3px] w-28"
            style={{ backgroundColor: slide.accentHex }}
          />
          <p className="font-mono text-sm uppercase tracking-[0.34em] text-titanium">
            {slide.subtitle}
          </p>
          <h2
            className="mt-4 text-6xl font-bold tracking-[-0.04em] lg:text-8xl"
            style={{ color: slide.accentHex }}
          >
            {slide.title}
          </h2>

          {slide.winnerDisplayName ? (
            <>
              <p className="tabular mt-8 font-mono text-5xl font-bold text-ink lg:text-6xl">
                {slide.metricValueFormatted}
              </p>
              <div className="mt-8 border border-hairline-active bg-graphite px-10 py-6">
                <p className="font-mono text-xl font-bold tracking-[0.26em] text-amber-bright">
                  {slide.winnerPublicCode}
                </p>
                <p className="mt-2 text-4xl font-bold tracking-tight text-ink lg:text-5xl">
                  {slide.winnerDisplayName}
                </p>
                <p className="mt-2 font-mono text-xs uppercase tracking-[0.2em] text-titanium">
                  {slide.winnerBranchYear}
                  {slide.metricContext ? ` • ${slide.metricContext}` : ''}
                </p>
              </div>
            </>
          ) : (
            <div className="mt-10 border border-hairline bg-graphite px-10 py-6 font-mono text-sm uppercase tracking-[0.24em] text-muted">
              NO QUALIFYING RECORD
            </div>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Bottom MC Keyboard Hint & Controls */}
      <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
        <span>← / → STEP • SPACE {autoPlay ? 'PAUSE' : 'RESUME'} (8s)</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIndex((i) => (i - 1 + slides.length) % slides.length)}
            className="border border-hairline bg-graphite p-2 text-titanium hover:text-ink"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setAutoPlay((p) => !p)}
            className="border border-hairline bg-graphite p-2 text-titanium hover:text-ink"
          >
            {autoPlay ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setIndex((i) => (i + 1) % slides.length)}
            className="border border-hairline bg-graphite p-2 text-titanium hover:text-ink"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
