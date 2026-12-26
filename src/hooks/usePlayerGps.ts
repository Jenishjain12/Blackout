'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { getClientAuth } from '@/lib/firebase-client';
import { haversineMeters } from '@/lib/geo-math';
import type { GpsPublicConfig, PlayerRestrictionInfo } from '@/types/game';

/** Non-sensitive UI persistence key (ZERO tokens, ZERO coordinates). */
export const LIVENESS_UI_STORAGE_KEY = 'blackout_ui_liveness_v1';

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

function readUiLiveness(): { lastSyncAtMs: number | null; gpsOffExpiresAtMs: number | null } {
  if (typeof window === 'undefined') return { lastSyncAtMs: null, gpsOffExpiresAtMs: null };
  try {
    const raw = window.localStorage.getItem(LIVENESS_UI_STORAGE_KEY);
    if (!raw) return { lastSyncAtMs: null, gpsOffExpiresAtMs: null };
    const parsed = JSON.parse(raw) as { lastSyncAtMs?: unknown; gpsOffExpiresAtMs?: unknown };
    return {
      lastSyncAtMs: typeof parsed.lastSyncAtMs === 'number' ? parsed.lastSyncAtMs : null,
      gpsOffExpiresAtMs:
        typeof parsed.gpsOffExpiresAtMs === 'number' ? parsed.gpsOffExpiresAtMs : null,
    };
  } catch {
    return { lastSyncAtMs: null, gpsOffExpiresAtMs: null };
  }
}

function writeUiLiveness(lastSyncAtMs: number | null, gpsOffExpiresAtMs: number | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LIVENESS_UI_STORAGE_KEY,
      JSON.stringify({ lastSyncAtMs, gpsOffExpiresAtMs })
    );
  } catch {
    // Ignore storage quota errors
  }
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
  gpsOffExpiresAtMs: number | null;
  lastSuccessfulServerSyncAtMs: number | null;
  isNetworkOffline: boolean;
  offlineExpiresAtMs: number | null;
  recoveredToast: boolean;
  retryNow: () => void;
}

export function usePlayerGps(input: {
  enabled: boolean;
  gpsConfig: GpsPublicConfig | null | undefined;
  waveEndingSoon: boolean;
  onRestrictionChange?: (isRestricted: boolean, restriction: PlayerRestrictionInfo | null) => void;
}) {
  const { enabled, gpsConfig, waveEndingSoon, onRestrictionChange } = input;
  const offlineTimeoutMs = (gpsConfig?.offlineTimeoutSeconds ?? 300) * 1000;

  const [snap, setSnap] = useState<Omit<PlayerGpsSnapshot, 'retryNow'>>(() => {
    const saved = readUiLiveness();
    return {
      state: 'IDLE',
      lat: null,
      lng: null,
      accuracyMeters: null,
      headingDeg: null,
      errorHint: null,
      redZoneWarning: null,
      lastUploadAtMs: null,
      gpsOffExpiresAtMs: saved.gpsOffExpiresAtMs,
      lastSuccessfulServerSyncAtMs: saved.lastSyncAtMs,
      isNetworkOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
      offlineExpiresAtMs: null,
      recoveredToast: false,
    };
  });

  const lastUploadRef = useRef<{ lat: number; lng: number; atMs: number } | null>(null);
  const backoffRef = useRef<{ attempt: number; nextRetryAtMs: number }>({
    attempt: 0,
    nextRetryAtMs: 0,
  });
  const forcedWaveFixDoneRef = useRef(false);
  const recoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uploadIntervalMs = (gpsConfig?.uploadIntervalSec ?? 60) * 1000;
  const minMoveMeters = gpsConfig?.minMoveMeters ?? 25;

  const showRecoveredBanner = useCallback(() => {
    if (recoverTimerRef.current) clearTimeout(recoverTimerRef.current);
    setSnap((curr) => ({ ...curr, recoveredToast: true }));
    recoverTimerRef.current = setTimeout(() => {
      setSnap((curr) => ({ ...curr, recoveredToast: false }));
    }, 4_500);
  }, []);

  /**
   * Authenticated `fetch(..., { keepalive: true })` heartbeat.
   * Never uses unauthenticated `navigator.sendBeacon()`.
   */
  const sendHeartbeat = useCallback(
    async (
      event:
        | 'HEARTBEAT'
        | 'GPS_DENIED'
        | 'GPS_UNAVAILABLE'
        | 'PAGE_HIDDEN'
        | 'PAGE_CLOSED'
        | 'APP_RESUME',
      gpsPermissionState?: 'GRANTED' | 'DENIED' | 'PROMPT'
    ) => {
      if (!enabled || typeof window === 'undefined') return;
      try {
        const user = getClientAuth()?.currentUser ?? null;
        if (!user) return;
        const token = await user.getIdToken();
        const res = await fetch('/api/play/heartbeat', {
          method: 'POST',
          keepalive: event === 'PAGE_HIDDEN' || event === 'PAGE_CLOSED',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            event,
            ...(gpsPermissionState ? { gpsPermissionState } : {}),
            clientTimestamp: Date.now(),
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            gpsOffExpiresAtMs?: number | null;
            serverNow?: number;
          };
          const syncAt = data.serverNow ?? Date.now();
          const exp = data.gpsOffExpiresAtMs ?? null;
          writeUiLiveness(syncAt, exp);
          setSnap((curr) => ({
            ...curr,
            isNetworkOffline: false,
            offlineExpiresAtMs: null,
            lastSuccessfulServerSyncAtMs: syncAt,
            gpsOffExpiresAtMs: exp,
          }));
        }
      } catch {
        // Network unreachable — mark local offline countdown
        if (event !== 'PAGE_HIDDEN' && event !== 'PAGE_CLOSED') {
          setSnap((curr) => {
            const anchor = curr.lastSuccessfulServerSyncAtMs ?? Date.now();
            return {
              ...curr,
              isNetworkOffline: true,
              offlineExpiresAtMs: curr.offlineExpiresAtMs ?? anchor + offlineTimeoutMs,
            };
          });
        }
      }
    },
    [enabled, offlineTimeoutMs]
  );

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
          liveness?: {
            state: string;
            gpsOffExpiresAtMs: number | null;
            lastServerSeenAtMs: number;
            recovered?: boolean;
          };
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
        const syncAt = res.liveness?.lastServerSeenAtMs ?? nowMs;
        const gpsOffExp = res.liveness?.gpsOffExpiresAtMs ?? null;
        writeUiLiveness(syncAt, gpsOffExp);

        setSnap((curr) => ({
          ...curr,
          state: res.gpsStatus === 'LOW_ACCURACY' ? 'LOW_ACCURACY' : 'OK',
          redZoneWarning: res.redZoneWarning ?? null,
          lastUploadAtMs: nowMs,
          lastSuccessfulServerSyncAtMs: syncAt,
          gpsOffExpiresAtMs: gpsOffExp,
          isNetworkOffline: false,
          offlineExpiresAtMs: null,
        }));
        if (res.liveness?.recovered) {
          showRecoveredBanner();
        }
        onRestrictionChange?.(res.isRestricted, res.restriction);
      } catch (err) {
        const apiErr = err as Partial<ApiFetchError> & { retryAfterSeconds?: number };
        const status = apiErr?.status;
        const isServerThrottle = status === 429 || status === 503;
        const isTrueNetworkDrop =
          status === 0 ||
          status === undefined ||
          (typeof navigator !== 'undefined' && !navigator.onLine);

        if (isServerThrottle || isTrueNetworkDrop) {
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
        // Only flash OFFLINE banner on true network errors — NEVER on HTTP 429/503!
        if (isTrueNetworkDrop && !isServerThrottle) {
          setSnap((curr) => {
            const anchor = curr.lastSuccessfulServerSyncAtMs ?? nowMs;
            return {
              ...curr,
              isNetworkOffline: true,
              offlineExpiresAtMs: curr.offlineExpiresAtMs ?? anchor + offlineTimeoutMs,
            };
          });
        }
      }
    },
    [minMoveMeters, offlineTimeoutMs, onRestrictionChange, showRecoveredBanner, uploadIntervalMs]
  );

  const retryNow = useCallback(() => {
    backoffRef.current = { attempt: 0, nextRetryAtMs: 0 };
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => void uploadFix(pos, true),
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            void sendHeartbeat('GPS_DENIED', 'DENIED');
          } else {
            void sendHeartbeat('GPS_UNAVAILABLE');
          }
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
      );
    } else {
      void sendHeartbeat('APP_RESUME');
    }
  }, [sendHeartbeat, uploadFix]);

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

  // Online / Offline, visibilitychange, pagehide/pageshow listeners
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const onOffline = () => {
      setSnap((curr) => {
        const anchor = curr.lastSuccessfulServerSyncAtMs ?? Date.now();
        return {
          ...curr,
          isNetworkOffline: true,
          offlineExpiresAtMs: curr.offlineExpiresAtMs ?? anchor + offlineTimeoutMs,
        };
      });
    };
    const onOnline = () => {
      backoffRef.current = { attempt: 0, nextRetryAtMs: 0 };
      setSnap((curr) => ({ ...curr, isNetworkOffline: false, offlineExpiresAtMs: null }));
      void sendHeartbeat('APP_RESUME');
      retryNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void sendHeartbeat('PAGE_HIDDEN');
      } else if (document.visibilityState === 'visible') {
        void sendHeartbeat('APP_RESUME');
        retryNow();
      }
    };
    const onPageHide = () => {
      void sendHeartbeat('PAGE_CLOSED');
    };
    const onPageShow = () => {
      void sendHeartbeat('APP_RESUME');
      retryNow();
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [enabled, offlineTimeoutMs, retryNow, sendHeartbeat]);

  // Periodic 30s heartbeat STRICTLY while GPS is off so server knows phone is online
  useEffect(() => {
    if (!enabled) return;
    if (snap.state !== 'PERMISSION_DENIED' && snap.state !== 'UNAVAILABLE') return;
    const id = setInterval(() => {
      void sendHeartbeat(
        snap.state === 'PERMISSION_DENIED' ? 'GPS_DENIED' : 'GPS_UNAVAILABLE',
        snap.state === 'PERMISSION_DENIED' ? 'DENIED' : undefined
      );
    }, 30_000);
    return () => clearInterval(id);
  }, [enabled, snap.state, sendHeartbeat]);

  // Permissions API change watcher (detects quick-settings Location toggle promptly!)
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || !navigator.permissions?.query) return;
    let statusRef: PermissionStatus | null = null;
    const onChange = () => {
      if (!statusRef) return;
      if (statusRef.state === 'denied') {
        setSnap((curr) => ({ ...curr, state: 'PERMISSION_DENIED' }));
        void sendHeartbeat('GPS_DENIED', 'DENIED');
      } else if (statusRef.state === 'granted') {
        retryNow();
      }
    };
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((perm) => {
        statusRef = perm;
        perm.addEventListener('change', onChange);
      })
      .catch(() => undefined);

    return () => {
      statusRef?.removeEventListener('change', onChange);
    };
  }, [enabled, retryNow, sendHeartbeat]);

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
            gpsOffExpiresAtMs:
              curr.gpsOffExpiresAtMs ??
              Date.now() + (gpsConfig?.gpsOffTimeoutSeconds ?? 300) * 1000,
            errorHint:
              'Location blocked. Android Chrome: Site settings → Location → Allow. iOS Safari: Settings → Privacy → Location Services → Safari → While Using.',
          }));
          void sendHeartbeat('GPS_DENIED', 'DENIED');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setSnap((curr) => ({
            ...curr,
            state: 'UNAVAILABLE',
            gpsOffExpiresAtMs:
              curr.gpsOffExpiresAtMs ??
              Date.now() + (gpsConfig?.gpsOffTimeoutSeconds ?? 300) * 1000,
            errorHint: 'GPS signal unavailable — step outdoors away from concrete roofs.',
          }));
          void sendHeartbeat('GPS_UNAVAILABLE');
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
      if (recoverTimerRef.current) clearTimeout(recoverTimerRef.current);
    };
  }, [enabled, gpsConfig?.gpsEnabled, gpsConfig?.gpsOffTimeoutSeconds, sendHeartbeat, uploadFix]);

  return { ...snap, retryNow };
}
