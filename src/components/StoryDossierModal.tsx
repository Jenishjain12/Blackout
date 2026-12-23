'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import { renderStoryDossierCanvas } from '@/lib/dossier-card';
import { cn } from '@/lib/cn';
import type { DossierTheme, PlayerDossierPayload } from '@/types/game';

interface StoryDossierModalProps {
  open: boolean;
  dossier: PlayerDossierPayload | null;
  onClose: () => void;
}

export function StoryDossierModal({
  open,
  dossier,
  onClose,
}: StoryDossierModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [theme, setTheme] = useState<DossierTheme>('OBSIDIAN');
  const [showName, setShowName] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !dossier || !canvasRef.current) return;
    setError(null);
    void renderStoryDossierCanvas(canvasRef.current, dossier, {
      theme,
      showName,
    }).catch(() => setError('Could not render Story Card preview.'));
  }, [open, dossier, theme, showName]);

  const toPngBlob = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      if (!canvasRef.current) return resolve(null);
      canvasRef.current.toBlob((blob) => resolve(blob), 'image/png', 1.0);
    });

  const handleDownload = async () => {
    if (!dossier) return;
    setError(null);
    const blob = await toPngBlob();
    if (!blob) {
      setError('Failed to export PNG image on this browser.');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `blackout-dossier-${dossier.publicCode.toLowerCase()}.png`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleShare = async () => {
    if (!dossier) return;
    setError(null);
    const blob = await toPngBlob();
    if (!blob) {
      setError('Failed to export PNG image on this browser.');
      return;
    }
    const file = new File(
      [blob],
      `blackout-dossier-${dossier.publicCode.toLowerCase()}.png`,
      { type: 'image/png' }
    );
    const nav = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
    };
    if (nav.canShare && nav.canShare({ files: [file] }) && navigator.share) {
      try {
        await navigator.share({
          files: [file],
          title: `BLACKOUT Dossier — ${dossier.publicCode}`,
        });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      }
    }
    await handleDownload();
  };

  const handleCopyCaption = async () => {
    if (!dossier) return;
    const handle = dossier.storyHandleText.trim();
    const lines = [
      `${dossier.primaryBadge.label} • ${dossier.publicCode} — ${dossier.tagsCount} TAGS • ${dossier.distanceKmFormatted}`,
      `BLACKOUT // ${dossier.storyEventLabel}${handle ? ` ${handle}` : ''}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy caption automatically.');
    }
  };

  return (
    <AnimatePresence>
      {open && dossier && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/90 p-3 backdrop-blur-sm"
        >
          <motion.div
            initial={{ scale: 0.96, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.96, y: 12 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[96vh] w-full max-w-md flex-col overflow-hidden border border-hairline bg-graphite"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-hairline px-4 py-3">
              <div>
                <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
                  9:16 Classified Dossier
                </p>
                <p className="font-mono text-[10px] text-muted">
                  1080 × 1920 PNG • Story Safe-Zone Ready
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dossier modal"
                className="touch-target flex items-center justify-center p-1 text-titanium hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scaled Live Canvas Preview */}
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-obsidian p-4">
              <canvas
                ref={canvasRef}
                className="max-h-[54vh] w-auto border border-hairline"
                style={{ aspectRatio: '9 / 16' }}
              />
            </div>

            {/* Controls */}
            <div className="flex shrink-0 flex-col gap-3 border-t border-hairline bg-graphite p-4">
              {error && (
                <p className="border border-crimson/60 bg-crimson/10 px-3 py-1.5 text-[11px] text-crimson-bright">
                  {error}
                </p>
              )}

              {/* Theme Picker */}
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'OBSIDIAN', label: 'Obsidian' },
                    { id: 'ARCHIVE_BW', label: 'Archive B&W' },
                    { id: 'TUNGSTEN', label: 'Tungsten' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={cn(
                      'border py-2 font-mono text-[10px] font-semibold uppercase tracking-wider transition',
                      theme === t.id
                        ? 'border-ink bg-ink text-obsidian'
                        : 'border-hairline bg-carbon text-titanium hover:text-ink'
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* Privacy Toggle */}
              <div className="flex items-center justify-between border border-hairline bg-obsidian px-3 py-2 text-xs">
                <span className="font-mono text-[10px] uppercase tracking-wider text-titanium">
                  Identity Display
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowName(true)}
                    className={cn(
                      'border px-2.5 py-1 font-mono text-[9px] uppercase',
                      showName
                        ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                        : 'border-hairline text-muted'
                    )}
                  >
                    Show Name
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowName(false)}
                    className={cn(
                      'border px-2.5 py-1 font-mono text-[9px] uppercase',
                      !showName
                        ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                        : 'border-hairline text-muted'
                    )}
                  >
                    Callsign Only
                  </button>
                </div>
              </div>

              {/* Action Buttons */}
              <button
                type="button"
                onClick={() => void handleShare()}
                className="touch-target flex w-full items-center justify-center gap-2 bg-crimson py-3 font-mono text-xs font-bold uppercase tracking-[0.18em] text-ink hover:bg-crimson-bright"
              >
                <Share2 className="h-4 w-4" />
                Share to Story
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  className="touch-target flex items-center justify-center gap-1.5 border border-hairline-active bg-carbon py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink hover:border-ink"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PNG
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyCaption()}
                  className="touch-target flex items-center justify-center gap-1.5 border border-hairline-active bg-carbon py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink hover:border-ink"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-bright" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy IG Caption
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
