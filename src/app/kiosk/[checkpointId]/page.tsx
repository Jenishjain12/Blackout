'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import { Loader2, Lock, Radio, RefreshCw } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { QR_PRINT_OPTIONS } from '@/lib/qr-utils';
import { useServerClock } from '@/hooks/useServerClock';

interface KioskPayload {
  ok: true;
  checkpointId: string;
  sectorName: string;
  waveActive: boolean;
  waveNumber: number | null;
  rotationSeconds: number;
  bucketEndMs: number;
  serverTimeMs: number;
  rotatingPin: string;
  rotatingQrPayload: string;
}

/**
 * Live rotating Checkpoint Station display (`/kiosk/[checkpointId]`).
 * Requires Admin or Marshal session cookie. Auto-refreshes signed rotating QR +
 * big tabular 4-char Backup PIN with Wake Lock and progress bar countdown.
 */
export default function KioskPage({
  params,
}: {
  params: Promise<{ checkpointId: string }>;
}) {
  const { checkpointId } = use(params);
  const [data, setData] = useState<KioskPayload | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(false);

  const { nowMs } = useServerClock(data?.serverTimeMs);

  // Screen Wake Lock
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const req = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) wakeLock = await nav.wakeLock.request('screen');
      } catch {
        // unsupported
      }
    };
    void req();
    return () => {
      void wakeLock?.release().catch(() => undefined);
    };
  }, []);

  const fetchKiosk = useCallback(async () => {
    try {
      const res = await apiFetch<KioskPayload>(
        `/api/kiosk/${encodeURIComponent(checkpointId)}`,
        { requireAuth: true }
      );
      setData(res);
      setAuthNeeded(false);
      setError(null);
      const url = await QRCode.toDataURL(res.rotatingQrPayload, {
        ...QR_PRINT_OPTIONS,
        width: 520,
      });
      setQrUrl(url);
    } catch (err) {
      const e = err as ApiFetchError;
      if (e.status === 401 || e.status === 403) {
        setAuthNeeded(true);
      }
      setError(e.message || 'Unable to load checkpoint kiosk.');
    }
  }, [checkpointId]);

  useEffect(() => {
    void fetchKiosk();
  }, [fetchKiosk]);

  // Auto-refresh right after bucket rolls over
  useEffect(() => {
    if (!data) return;
    const remaining = data.bucketEndMs - Date.now();
    const delay = Math.max(1500, remaining + 600);
    const id = setTimeout(() => void fetchKiosk(), delay);
    return () => clearTimeout(id);
  }, [data, fetchKiosk]);

  if (authNeeded) {
    return (
      <main className="bg-tactical-grid flex min-h-screen flex-col items-center justify-center bg-obsidian px-6 text-center text-ink">
        <Lock className="h-8 w-8 text-amber-bright" />
        <h1 className="mt-3 text-xl font-bold">Marshal / Admin Authentication Required</h1>
        <p className="mt-2 max-w-sm text-xs text-titanium">
          Sign into <Link href="/marshal" className="text-ink underline">/marshal</Link> (with your shift PIN) or <Link href="/admin" className="text-ink underline">/admin</Link> on this tablet/phone first, then reopen this checkpoint kiosk.
        </p>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-obsidian text-titanium">
        {error ? (
          <>
            <p className="text-sm text-crimson-bright">{error}</p>
            <button
              type="button"
              onClick={() => void fetchKiosk()}
              className="touch-target border border-hairline-active bg-graphite px-4 py-2 font-mono text-xs uppercase text-ink"
            >
              <RefreshCw className="mr-1.5 inline h-3.5 w-3.5" />
              Retry
            </button>
          </>
        ) : (
          <>
            <Loader2 className="h-6 w-6 animate-spin" />
            <span className="font-mono text-xs uppercase tracking-widest">
              Loading Live Station...
            </span>
          </>
        )}
      </main>
    );
  }

  const totalMs = data.rotationSeconds * 1000;
  const remainingMs = Math.max(0, data.bucketEndMs - nowMs);
  const progressPct = Math.min(100, Math.max(0, (remainingMs / totalMs) * 100));
  const secsLeft = Math.ceil(remainingMs / 1000);

  return (
    <main className="bg-tactical-grid flex min-h-screen flex-col justify-between bg-obsidian text-ink">
      {/* Top Progress Bar */}
      <div className="h-1.5 w-full bg-carbon">
        <div
          className="h-full bg-amber-signal transition-all duration-500"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <header className="flex items-center justify-between border-b border-hairline bg-graphite px-6 py-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.26em] text-muted">
            BLACKOUT // PRAVAH 2027 • LIVE CHECKPOINT STATION
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            {data.sectorName}
          </h1>
        </div>
        <div className="text-right">
          <span className="inline-flex items-center gap-2 border border-amber-signal/60 bg-amber-signal/15 px-3 py-1 font-mono text-xs font-semibold uppercase tracking-wider text-amber-bright">
            <Radio className="h-3.5 w-3.5 animate-pulse" />
            {data.waveActive ? `WAVE ${data.waveNumber} LIVE` : 'STANDBY'}
          </span>
          <p className="tabular mt-1 font-mono text-xs text-muted">
            ROTATES IN {secsLeft}s
          </p>
        </div>
      </header>

      <section className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-8 px-6 py-8 text-center">
        <div className="border-4 border-white bg-white p-3">
          {qrUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrUrl}
              alt={`Rotating Checkpoint QR for ${data.sectorName}`}
              className="h-64 w-64 sm:h-80 sm:w-80"
            />
          )}
        </div>

        <div>
          <p className="font-mono text-xs uppercase tracking-[0.28em] text-muted">
            ROTATING BACKUP PIN
          </p>
          <p className="tabular mt-2 font-mono text-6xl font-bold tracking-[0.3em] text-amber-bright sm:text-7xl">
            {data.rotatingPin}
          </p>
        </div>
      </section>

      <footer className="border-t border-hairline bg-graphite px-6 py-3 text-center font-mono text-xs uppercase tracking-[0.18em] text-muted">
        LIVE SCAN ONLY • SCREENSHOTS EXPIRE AUTOMATICALLY • NO RUNNING • NO CONTACT
      </footer>
    </main>
  );
}
