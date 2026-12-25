'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { haversineMeters } from '@/lib/geo-math';
import type { GpsPublicConfig, PlayerRestrictionInfo } from '@/types/game';

/**
 * Pure capped exponential backoff with jitter for `/api/play/location`.
 * Honors server `retryAfterSeconds` when supplied on 429/503 responses.
 */
export function computeGpsBackoffDelayMs(input: {
  attempt: number;
  retryAfterSeconds?: number | null;
  randomValue?: number;
}): number {
  const rand = input.randomValue ?? Math.random();
  const safeJitter = Math.max(0, Math.min(1, rand)) * 2_000;
  if (
    typeof input.retryAfterSeconds === 'number' &&
    Number.isFinite(input.retryAfterSeconds) &&
    input.retryAfterSeconds > 0
  ) {
    return Math.min(60_000, Math.round(input.retryAfterSeconds * 1_000)) + Math.round(safeJitter);
  }
  const exp = Math.min(60_000, 3_000 * Math.pow(2, Math.max(0, input.attempt)));
  return Math.round(exp + safeJitter);
}

export type ClientGpsState =
  | 'IDLE'
  | 'OK'
  | 'LOW_ACCURACY'
  | 'PERMISSION_DENIED'
  | 'UNAVAILABLE'
  | 'INSECURE_CONTEXT';

export interface PlayerGpsSnapshot {
  state: ClientGpsState;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  headingDeg: number | null;
  errorHint: string | null;
  redZoneWarning: {
    zoneName: string;
    hitCount: number;
    hitsRequired: number;
    exitCardinal: string;
    exitDistanceMeters: number;
  } | null;
  lastUploadAtMs: number | null;
}

export function usePlayerGps(input: {
  enabled: boolean;
  gpsConfig: GpsPublicConfig | null | undefined;
  waveEndingSoon: boolean;
  onRestrictionChange?: (isRestricted: boolean, restriction: PlayerRestrictionInfo | null) => void;
}) {
  const { enabled, gpsConfig, waveEndingSoon, onRestrictionChange } = input;
  const [snap, setSnap] = useState<PlayerGpsSnapshot>({
    state: 'IDLE',
    lat: null,
    lng: null,
    accuracyMeters: null,
    headingDeg: null,
    errorHint: null,
    redZoneWarning: null,
    lastUploadAtMs: null,
  });

  const lastUploadRef = useRef<{ lat: number; lng: number; atMs: number } | null>(null);
  const backoffRef = useRef<{ attempt: number; nextRetryAtMs: number }>({
    attempt: 0,
    nextRetryAtMs: 0,
  });
  const forcedWaveFixDoneRef = useRef(false);
  const uploadIntervalMs = ((gpsConfig?.uploadIntervalSec ?? 60) * 1000);
  const minMoveMeters = gpsConfig?.minMoveMeters ?? 25;

  const uploadFix = useCallback(
    async (pos: GeolocationPosition, force = false) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const accuracyMeters = Math.round(pos.coords.accuracy);
      const nowMs = Date.now();

      const prev = lastUploadRef.current;
      const moved = prev ? haversineMeters(prev, { lat, lng }) : Infinity;
      const elapsed = prev ? nowMs - prev.atMs : Infinity;

      const minThrottleMs = Math.max(5_000, Math.min(25_000, uploadIntervalMs * 0.45));
      const shouldSend =
        force ||
        !prev ||
        elapsed >= uploadIntervalMs ||
        (moved >= minMoveMeters && elapsed >= minThrottleMs);

      setSnap((curr) => ({
        ...curr,
        lat,
        lng,
        accuracyMeters,
        headingDeg: pos.coords.heading ?? null,
        errorHint: null,
        state: accuracyMeters > 35 ? 'LOW_ACCURACY' : 'OK',
      }));

      if (!shouldSend) return;
      if (!force && nowMs < backoffRef.current.nextRetryAtMs) return;
      lastUploadRef.current = { lat, lng, atMs: nowMs };

      try {
        const res = await apiFetch<{
          ok: true;
          gpsStatus: 'OK' | 'LOW_ACCURACY' | 'PERMISSION_DENIED';
          isRestricted: boolean;
          restriction: PlayerRestrictionInfo | null;
          redZoneWarning?: PlayerGpsSnapshot['redZoneWarning'];
        }>('/api/play/location', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            lat,
            lng,
            accuracyMeters,
            headingDeg: pos.coords.heading ?? null,
            speedMps: pos.coords.speed ?? null,
            clientTimestamp: pos.timestamp || nowMs,
            permissionState: 'GRANTED',
          }),
        });

        backoffRef.current = { attempt: 0, nextRetryAtMs: 0 };
        setSnap((curr) => ({
          ...curr,
          state: res.gpsStatus === 'LOW_ACCURACY' ? 'LOW_ACCURACY' : 'OK',
          redZoneWarning: res.redZoneWarning ?? null,
          lastUploadAtMs: nowMs,
        }));
        onRestrictionChange?.(res.isRestricted, res.restriction);
      } catch (err) {
        const apiErr = err as Partial<ApiFetchError> & { retryAfterSeconds?: number };
        const isTransientOrRateLimit =
          apiErr?.status === 429 ||
          apiErr?.status === 503 ||
          apiErr?.status === 0 ||
          apiErr?.status === undefined;
        if (isTransientOrRateLimit) {
          const delayMs = computeGpsBackoffDelayMs({
            attempt: backoffRef.current.attempt,
            retryAfterSeconds:
              typeof apiErr?.retryAfterSeconds === 'number'
                ? apiErr.retryAfterSeconds
                : null,
          });
          backoffRef.current = {
            attempt: Math.min(backoffRef.current.attempt + 1, 6),
            nextRetryAtMs: nowMs + delayMs,
          };
        }
        // Keep local countdowns / Yellow exit UI responsive while backing off
      }
    },
    [minMoveMeters, onRestrictionChange, uploadIntervalMs]
  );

  // Forced single fix when a Blackout Wave enters its final 20 seconds
  useEffect(() => {
    if (!waveEndingSoon) {
      forcedWaveFixDoneRef.current = false;
      return;
    }
    if (!enabled || forcedWaveFixDoneRef.current || typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }
    forcedWaveFixDoneRef.current = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => void uploadFix(pos, true),
      () => undefined,
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    );
  }, [enabled, waveEndingSoon, uploadFix]);

  useEffect(() => {
    if (!enabled || gpsConfig?.gpsEnabled === false) return;
    if (typeof window === 'undefined') return;

    if (!window.isSecureContext) {
      setSnap((curr) => ({
        ...curr,
        state: 'INSECURE_CONTEXT',
        errorHint: 'GPS requires HTTPS. Open the live https:// URL on your phone.',
      }));
      return;
    }

    if (!navigator.geolocation) {
      setSnap((curr) => ({
        ...curr,
        state: 'UNAVAILABLE',
        errorHint: 'This browser does not support Geolocation.',
      }));
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => void uploadFix(pos),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setSnap((curr) => ({
            ...curr,
            state: 'PERMISSION_DENIED',
            errorHint:
              'Location blocked. Android Chrome: Site settings → Location → Allow. iOS Safari: Settings → Privacy → Location Services → Safari → While Using.',
          }));
          void apiFetch('/api/play/location', {
            method: 'POST',
            requireAuth: true,
            body: JSON.stringify({ permissionState: 'DENIED' }),
          }).catch(() => undefined);
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setSnap((curr) => ({
            ...curr,
            state: 'UNAVAILABLE',
            errorHint: 'GPS signal unavailable — step outdoors away from concrete roofs.',
          }));
        } else {
          setSnap((curr) => ({
            ...curr,
            errorHint: 'GPS fix timed out — retrying automatically.',
          }));
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5_000,
        timeout: 15_000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [enabled, gpsConfig?.gpsEnabled, uploadFix]);

  return snap;
}
