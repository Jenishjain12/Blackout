'use client';

import { useEffect, useState } from 'react';

/**
 * Computes client-to-server clock offset using `/api/health` (and game state timestamps)
 * so countdown timers never drift on phones with skewed clocks.
 */
export function useServerClock(serverTimeHintMs?: number | null): {
  nowMs: number;
  offsetMs: number;
} {
  const [offsetMs, setOffsetMs] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    const sync = async () => {
      try {
        const sentAt = Date.now();
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (!res.ok) return;
        const receivedAt = Date.now();
        const data = (await res.json()) as { serverTimeMs?: number };
        if (active && typeof data.serverTimeMs === 'number') {
          const rtt = receivedAt - sentAt;
          const estimatedServerNow = data.serverTimeMs + rtt / 2;
          setOffsetMs(estimatedServerNow - receivedAt);
        }
      } catch {
        // Silently keep last known offset
      }
    };
    sync();
    const resyncTimer = setInterval(sync, 60_000);
    return () => {
      active = false;
      clearInterval(resyncTimer);
    };
  }, []);

  useEffect(() => {
    if (typeof serverTimeHintMs === 'number' && serverTimeHintMs > 0) {
      const drift = serverTimeHintMs - Date.now();
      if (Math.abs(drift - offsetMs) > 5_000) {
        setOffsetMs(drift);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverTimeHintMs]);

  useEffect(() => {
    setTick(Date.now());
    const id = setInterval(() => setTick(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  return { nowMs: tick + offsetMs, offsetMs };
}
