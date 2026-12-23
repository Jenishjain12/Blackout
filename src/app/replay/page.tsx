'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Film, Loader2, Lock } from 'lucide-react';
import { ReplayPlayer } from '@/components/ReplayPlayer';
import type { ReplayFullPayload } from '@/types/game';

/**
 * Public shareable post-game `/replay` page.
 * Strictly gated by server spoiler lock (`phase === 'ENDED' && replayPublished === true`).
 */
export default function ReplayPage() {
  const [loading, setLoading] = useState(true);
  const [replay, setReplay] = useState<ReplayFullPayload | null>(null);
  const [lockedMsg, setLockedMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/display/replay')
      .then(async (res) => {
        const data = (await res.json()) as {
          ok?: boolean;
          replay?: ReplayFullPayload;
          error?: string;
        };
        if (res.ok && data.replay) {
          setReplay(data.replay);
        } else {
          setLockedMsg(data.error || 'Replay unlocks after the final showdown concludes.');
        }
      })
      .catch(() => setLockedMsg('Unable to load replay right now.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <main className="bg-tactical-grid min-h-screen bg-obsidian px-4 py-6 text-ink">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <header className="flex items-center justify-between border-b border-hairline pb-3">
          <div>
            <h1 className="font-mono text-sm font-bold uppercase tracking-[0.22em] text-ink">
              <Film className="mr-2 inline h-4 w-4 text-crimson-bright" />
              BLACKOUT // 60S MATCH REPLAY
            </h1>
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
              PRAVAH 2027 • SKIT JAIPUR
            </p>
          </div>
          <Link
            href="/play"
            className="inline-flex items-center gap-1.5 border border-hairline-active bg-graphite px-3 py-1.5 font-mono text-[10px] uppercase text-titanium hover:text-ink"
          >
            <ArrowLeft className="h-3 w-3" />
            My Dossier
          </Link>
        </header>

        {loading ? (
          <div className="py-20 text-center text-muted">
            <Loader2 className="mx-auto h-6 w-6 animate-spin" />
            <p className="mt-2 font-mono text-xs uppercase tracking-widest">
              Loading Declassified Track Data...
            </p>
          </div>
        ) : replay ? (
          <ReplayPlayer payload={replay} showExportControls autoStart />
        ) : (
          <div className="mx-auto my-16 max-w-md border border-hairline bg-graphite p-8 text-center">
            <Lock className="mx-auto h-8 w-8 text-amber-bright" />
            <h2 className="mt-3 text-lg font-bold text-ink">Replay Classified</h2>
            <p className="mt-2 text-xs leading-relaxed text-titanium">
              {lockedMsg || 'Replay unlocks after the final showdown.'}
            </p>
            <Link
              href="/display"
              className="touch-target mt-5 inline-flex items-center justify-center border border-hairline-active bg-carbon px-5 py-2.5 font-mono text-xs uppercase tracking-wider text-ink hover:border-ink"
            >
              Watch Live Public Board
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}
