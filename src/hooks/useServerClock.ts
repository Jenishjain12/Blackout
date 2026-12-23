'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  computeRttMidpointOffsetMs,
  medianOfNumbers,
} from '@/lib/sensory-scheduler';

/**
 * Computes client-to-server clock offset using median-of-3 lightweight
 * `/api/health/time` samples (zero Firestore reads) so synchronized alarms
 * and countdown timers stay tight across skewed student phones.
 */
export function useServerClock(serverTimeHintMs?: number | null): {
  nowMs: number;
  offsetMs: number;
  syncErrorMs: number | null;
  resyncClock: () => Promise<number>;
} {
  const [offsetMs, setOffsetMs] = useState(0);
  const [syncErrorMs, setSyncErrorMs] = useState<number | null>(null);
  const [tick, setTick] = useState<number>(() => Date.now());

  const resyncClock = useCallback(async (): Promise<number> => {
    const offsets: number[] = [];
    let bestHalfRtt = Infinity;

    for (let i = 0; i < 3; i++) {
      try {
        const sentAt = Date.now();
        const res = await fetch('/api/health/time', { cache: 'no-store' });
        if (!res.ok) continue;
        const receivedAt = Date.now();
        const data = (await res.json()) as { serverNow?: number; serverTimeMs?: number };
        const serverNow = data.serverNow ?? data.serverTimeMs;
        if (typeof serverNow === 'number') {
          const rtt = Math.max(0, receivedAt - sentAt);
          bestHalfRtt = Math.min(bestHalfRtt, rtt / 2);
          offsets.push(
            computeRttMidpointOffsetMs({
              sentAtMs: sentAt,
              receivedAtMs: receivedAt,
              serverNowMs: serverNow,
            })
          );
        }
      } catch {
        // Keep trying remaining samples
      }
    }

    if (offsets.length > 0) {
      const med = medianOfNumbers(offsets);
      setOffsetMs(med);
      setSyncErrorMs(Number.isFinite(bestHalfRtt) ? Math.round(bestHalfRtt) : null);
      return med;
    }
    return 0;
  }, []);

  useEffect(() => {
    void resyncClock();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void resyncClock();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const resyncTimer = setInterval(() => void resyncClock(), 90_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(resyncTimer);
    };
  }, [resyncClock]);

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
    const id = setInterval(() => setTick(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  return { nowMs: tick + offsetMs, offsetMs, syncErrorMs, resyncClock };
}
