'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer } from 'lucide-react';
import type { CheckpointDoc } from '@/types/game';

interface CheckpointPosterItem extends CheckpointDoc {
  qrPayload: string;
}

interface RenderedPoster extends CheckpointPosterItem {
  qrDataUrl: string;
}

interface PrintableCheckpointsProps {
  checkpoints: CheckpointPosterItem[];
  showRotatingPin?: boolean;
}

/**
 * Full-page A4 Outdoor Checkpoint QR Posters (1 poster per campus sector).
 * Built for bold outdoor visibility and high-contrast scanning under daylight.
 */
export function PrintableCheckpoints({
  checkpoints,
  showRotatingPin = false,
}: PrintableCheckpointsProps) {
  const [rendered, setRendered] = useState<RenderedPoster[]>([]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      const out: RenderedPoster[] = [];
      for (const c of checkpoints) {
        const qrDataUrl = await QRCode.toDataURL(c.qrPayload, {
          width: 600,
          margin: 2,
          errorCorrectionLevel: 'H',
          color: { dark: '#09090B', light: '#FFFFFF' },
        });
        out.push({ ...c, qrDataUrl });
      }
      if (active) setRendered(out);
    };
    if (checkpoints.length > 0) void run();
    else setRendered([]);
    return () => {
      active = false;
    };
  }, [checkpoints]);

  return (
    <div className="flex flex-col gap-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-ink">
            Outdoor Checkpoint QR Posters ({checkpoints.length} Full A4 Pages)
          </p>
          <p className="mt-1 text-xs text-muted">
            Mount in shaded outdoor spots for each sector. Players scan these during Blackout Waves to stay concealed.
          </p>
        </div>
        <button
          type="button"
          disabled={rendered.length === 0}
          onClick={() => window.print()}
          className="touch-target inline-flex items-center gap-2 bg-ink px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian transition hover:bg-titanium disabled:opacity-40"
        >
          <Printer className="h-4 w-4" />
          Print A4 Posters
        </button>
      </div>

      <div className="flex flex-col gap-6">
        {rendered.map((poster) => (
          <div
            key={poster.checkpointId}
            className="print-page-break print-avoid-break flex flex-col items-center justify-between border-2 border-black bg-white p-10 text-center text-[#09090B]"
            style={{ minHeight: '250mm' }}
          >
            <div className="w-full border-b-2 border-black pb-4">
              <p className="font-mono text-xs font-bold uppercase tracking-[0.28em] text-black/70">
                BLACKOUT // PRAVAH 2027 • SKIT JAIPUR
              </p>
              <p className="mt-2 font-mono text-sm font-bold uppercase tracking-[0.22em] text-[#D97706]">
                BLACKOUT WAVE CHECKPOINT
              </p>
            </div>

            <div className="my-6">
              <h2 className="text-4xl font-bold tracking-tight text-black">
                {poster.sectorName}
              </h2>
              <p className="mt-2 font-mono text-xs uppercase tracking-[0.2em] text-black/60">
                OPEN CHECK-IN SCANNER IN /PLAY TO VERIFY
              </p>
            </div>

            <div className="border-4 border-black p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={poster.qrDataUrl}
                alt={`Checkpoint QR for ${poster.sectorName}`}
                className="mx-auto h-72 w-72"
              />
            </div>

            {showRotatingPin && (
              <div className="mt-6 border-2 border-black px-8 py-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-black/60">
                  CURRENT ROTATING PIN
                </p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-[0.35em]">
                  {poster.rotatingCode}
                </p>
              </div>
            )}

            <div className="mt-8 w-full border-t-2 border-black pt-4">
              <p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-black">
                NO RUNNING • NO PHYSICAL CONTACT • SAFE OUTDOOR CHECKPOINT
              </p>
              <p className="mt-1 font-mono text-[10px] text-black/60">
                ID: {poster.checkpointId.toUpperCase()} • DO NOT RELOCATE OR COVER
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
