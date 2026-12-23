'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string; code?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[BLACKOUT Error Boundary]', error);
  }, [error]);

  const rawSummary = [
    error?.name ? `Name: ${error.name}` : null,
    error?.code ? `Code: ${error.code}` : null,
    error?.message ? `Message: ${error.message}` : `Raw: ${String(error)}`,
    error?.digest ? `Digest: ${error.digest}` : null,
    error?.stack
      ? `\nStack:\n${error.stack.split('\n').slice(0, 6).join('\n')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <main className="bg-tactical-grid flex min-h-screen flex-col items-center justify-center bg-obsidian px-6 text-center text-ink">
      <div className="w-full max-w-lg border border-crimson/60 bg-graphite p-6">
        <AlertTriangle className="mx-auto h-8 w-8 text-crimson-bright" />
        <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.22em] text-crimson-bright">
          Client Exception Detected
        </p>
        <h1 className="mt-2 text-xl font-bold tracking-tight">
          HUD encountered an unexpected error
        </h1>
        <pre className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap break-words border border-hairline bg-obsidian p-3 text-left font-mono text-[11px] text-titanium">
          {rawSummary || 'Empty error object.'}
        </pre>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            onClick={reset}
            className="touch-target inline-flex items-center gap-2 bg-crimson px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:bg-crimson-bright"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="touch-target border border-hairline-active bg-carbon px-4 py-2.5 font-mono text-xs uppercase tracking-wider text-ink hover:border-ink"
          >
            Hard Reload
          </button>
          <Link
            href="/"
            className="touch-target inline-flex items-center border border-hairline bg-obsidian px-4 py-2.5 font-mono text-xs uppercase tracking-wider text-titanium hover:text-ink"
          >
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
