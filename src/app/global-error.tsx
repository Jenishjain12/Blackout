'use client';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      <body className="flex min-h-screen flex-col items-center justify-center bg-[#09090B] px-6 text-center text-[#F4F4F5] font-sans">
        <div className="w-full max-w-md border border-[#DC2626]/60 bg-[#111114] p-6">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#EF4444]">
            BLACKOUT // CRITICAL RECOVERY
          </p>
          <h1 className="mt-2 text-lg font-bold">Application Error</h1>
          <p className="mt-3 break-words border border-[#27272A] bg-[#09090B] p-3 text-left font-mono text-[11px] text-[#A1A1AA]">
            {error?.message || 'A client-side exception occurred.'}
            {error?.digest ? `\nDigest: ${error.digest}` : ''}
          </p>
          <div className="mt-5 flex justify-center gap-2.5">
            <button
              type="button"
              onClick={reset}
              className="bg-[#DC2626] px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-white"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="border border-[#3F3F46] bg-[#18181B] px-4 py-2.5 font-mono text-xs uppercase tracking-wider text-[#F4F4F5]"
            >
              Reload Page
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
