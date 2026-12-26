'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Undo2,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import { apiFetch, getIdTokenOrNull, type ApiFetchError } from '@/lib/api-client';
import { scheduleHarmonicChime, unlockAudio } from '@/lib/audio-core';
import { cn, formatTimeIST } from '@/lib/cn';
import type { PhotoTagDoc, PhotoTagDqReason, PhotoTagRejectReason } from '@/types/game';

interface PhotoReviewDashboardProps {
  requireAdminAuth?: boolean;
  onToast?: (text: string, kind?: 'ok' | 'err') => void;
}

const REJECT_CHIPS: Array<{ key: string; reason: PhotoTagRejectReason; label: string }> = [
  { key: '1', reason: 'BLURRY_OR_UNREADABLE', label: '[1] Blurry' },
  { key: '2', reason: 'NO_BIB_OR_FACE_PROOF', label: '[2] No Bib/Face' },
  { key: '3', reason: 'INVALID_ZONE', label: '[3] Invalid Zone' },
  { key: '4', reason: 'TARGET_EXEMPT', label: '[4] Exempt / Other' },
];

const DQ_REASONS: Array<{ id: PhotoTagDqReason; label: string }> = [
  { id: 'COVERED_BIB', label: 'Covered Bib' },
  { id: 'MASKED_FACE', label: 'Masked Face' },
  { id: 'VANDALISM', label: 'Vandalism' },
  { id: 'CONTACT_VIOLATION', label: 'Contact Violation' },
  { id: 'PRIVACY_VIOLATION', label: 'Privacy Violation' },
  { id: 'SCREEN_PHOTO_CHEAT', label: 'Screen Photo Cheat' },
];

export function PhotoReviewDashboard({
  requireAdminAuth = false,
  onToast,
}: PhotoReviewDashboardProps) {
  const [items, setItems] = useState<PhotoTagDoc[]>([]);
  const [counts, setCounts] = useState({ pending: 0, escalated: 0, approved: 0, avgReviewLatencySec: null as number | null });
  const [role, setRole] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'PENDING' | 'ESCALATED' | 'RESOLVED'>('PENDING');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [dqOpen, setDqOpen] = useState(false);
  const [bibOverride, setBibOverride] = useState('');
  const [busy, setBusy] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [lastApprovedId, setLastApprovedId] = useState<string | null>(null);
  const [currentBlobUrl, setCurrentBlobUrl] = useState<string | null>(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);
  const blobCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const prevPendingRef = useRef(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchAuthenticatedBlob = useCallback(
    async (tagId: string): Promise<string> => {
      const cached = blobCacheRef.current.get(tagId);
      if (cached) return cached;

      const headers: Record<string, string> = {};
      if (requireAdminAuth) {
        const token = await getIdTokenOrNull();
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`/api/review/photo-tags/${tagId}/image`, {
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errJson?.error || `Failed to load photo (${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      blobCacheRef.current.set(tagId, url);
      return url;
    },
    [requireAdminAuth]
  );

  // Revoke object URLs on unmount to avoid memory leaks
  useEffect(() => {
    const cache = blobCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  const notify = useCallback(
    (msg: string, kind: 'ok' | 'err' = 'ok') => {
      onToast?.(msg, kind);
    },
    [onToast]
  );

  const loadQueue = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: true;
        role: string;
        items: PhotoTagDoc[];
        counts: typeof counts;
      }>(`/api/review/photo-tags?status=${statusFilter}&claim=${statusFilter === 'PENDING' ? 'true' : 'false'}`, {
        requireAuth: requireAdminAuth,
      });
      setItems(res.items);
      setCounts(res.counts);
      setRole(res.role);
      setSelectedIdx((i) => (res.items.length === 0 ? 0 : Math.min(i, res.items.length - 1)));
      if (soundOn && res.counts.pending > prevPendingRef.current) {
        unlockAudio();
        scheduleHarmonicChime({});
      }
      prevPendingRef.current = res.counts.pending;
    } catch {
      // Quiet retry on next visible poll
    }
  }, [requireAdminAuth, soundOn, statusFilter]);

  // 4s visible poll — pauses automatically when tab is hidden!
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'hidden') return;
      void loadQueue();
    };
    poll();
    const id = setInterval(poll, 4_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [loadQueue]);

  const current = items[selectedIdx] ?? null;

  useEffect(() => {
    setBibOverride(current?.claimedTargetPublicCode || '');
    setRejectOpen(false);
    setDqOpen(false);
    setZoomed(false);
  }, [current?.id, current?.claimedTargetPublicCode]);

  // Load current photo with Bearer token (Admin) or session cookie (Reviewer/Marshal)
  useEffect(() => {
    if (!current) {
      setCurrentBlobUrl(null);
      setImgError(null);
      setImgLoading(false);
      return;
    }
    const cached = blobCacheRef.current.get(current.id);
    if (cached) {
      setCurrentBlobUrl(cached);
      setImgError(null);
      setImgLoading(false);
      return;
    }
    let active = true;
    setCurrentBlobUrl(null);
    setImgError(null);
    setImgLoading(true);
    fetchAuthenticatedBlob(current.id)
      .then((url) => {
        if (active) setCurrentBlobUrl(url);
      })
      .catch((err) => {
        if (active) setImgError(err instanceof Error ? err.message : 'Unable to load photo.');
      })
      .finally(() => {
        if (active) setImgLoading(false);
      });
    return () => {
      active = false;
    };
  }, [current, fetchAuthenticatedBlob]);

  // Authenticated prefetch for next 2 images so advancing takes 0ms!
  useEffect(() => {
    const nextTwo = items.slice(selectedIdx + 1, selectedIdx + 3);
    for (const item of nextTwo) {
      if (blobCacheRef.current.has(item.id) || inFlightRef.current.has(item.id)) continue;
      inFlightRef.current.add(item.id);
      fetchAuthenticatedBlob(item.id)
        .catch(() => undefined)
        .finally(() => {
          inFlightRef.current.delete(item.id);
        });
    }
  }, [items, selectedIdx, fetchAuthenticatedBlob]);

  const decide = useCallback(
    async (
      decision: 'APPROVE' | 'REJECT' | 'ESCALATE' | 'ISSUE_DQ',
      extra?: { rejectReason?: PhotoTagRejectReason; dqReason?: PhotoTagDqReason; dqTargetRole?: 'TARGET' | 'HUNTER'; overrideEarlierConflict?: boolean }
    ) => {
      if (!current || busy) return;
      setBusy(true);
      try {
        const res = await apiFetch<{ ok: true; message: string; status: string }>(
          `/api/review/photo-tags/${current.id}/decide`,
          {
            method: 'POST',
            requireAuth: requireAdminAuth,
            body: JSON.stringify({
              decision,
              ...(bibOverride.trim() ? { resolvedTargetPublicCode: bibOverride.trim().toUpperCase() } : {}),
              ...extra,
            }),
          }
        );
        notify(res.message, 'ok');
        if (decision === 'APPROVE') {
          setLastApprovedId(current.id);
          if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
          undoTimerRef.current = setTimeout(() => setLastApprovedId(null), 8_000);
        }
        await loadQueue();
      } catch (err) {
        const e = err as ApiFetchError;
        notify(e.message || 'Action failed.', 'err');
      } finally {
        setBusy(false);
      }
    },
    [bibOverride, busy, current, loadQueue, notify, requireAdminAuth]
  );

  // Speed keyboard shortcuts: A / R / 1-4 / E / D / Z / J / K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'z') setZoomed((v) => !v);
      else if (k === 'j') setSelectedIdx((i) => Math.min(Math.max(0, items.length - 1), i + 1));
      else if (k === 'k') setSelectedIdx((i) => Math.max(0, i - 1));
      else if (k === 'a') void decide('APPROVE');
      else if (k === 'r') setRejectOpen((v) => !v);
      else if (k === 'e') void decide('ESCALATE');
      else if (k === 'd' && role === 'ADMIN') setDqOpen((v) => !v);
      else if (rejectOpen && ['1', '2', '3', '4'].includes(k)) {
        const chip = REJECT_CHIPS.find((c) => c.key === k);
        if (chip) void decide('REJECT', { rejectReason: chip.reason });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [decide, items.length, rejectOpen, role]);

  const undoLastApprove = async () => {
    if (!lastApprovedId) return;
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/photo-tags/${lastApprovedId}/revert`,
        { method: 'POST', requireAuth: true }
      );
      setLastApprovedId(null);
      notify(res.message, 'ok');
      void loadQueue();
    } catch (err) {
      const e = err as ApiFetchError;
      notify(e.message || 'Undo failed.', 'err');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Top Live Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border border-hairline bg-graphite px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] uppercase tracking-wider">
          <button
            type="button"
            onClick={() => setStatusFilter('PENDING')}
            className={cn(
              'border px-2.5 py-1 font-bold',
              statusFilter === 'PENDING'
                ? 'border-crimson bg-crimson text-ink'
                : 'border-hairline text-titanium',
              counts.pending > 0 && statusFilter !== 'PENDING' && 'animate-pulse text-crimson-bright'
            )}
          >
            PENDING: {counts.pending}
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('ESCALATED')}
            className={cn(
              'border px-2.5 py-1 font-bold',
              statusFilter === 'ESCALATED'
                ? 'border-amber-signal bg-amber-signal text-obsidian'
                : 'border-hairline text-amber-bright'
            )}
          >
            ESCALATED: {counts.escalated}
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('RESOLVED')}
            className={cn(
              'border px-2.5 py-1',
              statusFilter === 'RESOLVED' ? 'border-ink bg-ink text-obsidian' : 'border-hairline text-muted'
            )}
          >
            APPROVED: {counts.approved}
          </button>
          <span className="tabular text-muted">
            AVG: {counts.avgReviewLatencySec !== null ? `${counts.avgReviewLatencySec}s` : '—'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {lastApprovedId && role === 'ADMIN' && (
            <button
              type="button"
              onClick={() => void undoLastApprove()}
              className="inline-flex items-center gap-1 border border-amber-signal bg-amber-signal/15 px-3 py-1.5 font-mono text-[10px] font-bold uppercase text-amber-bright"
            >
              <Undo2 className="h-3 w-3" />
              Undo Last Approve
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!soundOn) unlockAudio();
              setSoundOn((v) => !v);
            }}
            className="flex h-10 w-10 items-center justify-center border border-hairline bg-carbon text-titanium"
            aria-label="Toggle review chime"
          >
            {soundOn ? <Volume2 className="h-4 w-4 text-emerald-bright" /> : <VolumeX className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="flex h-10 w-10 items-center justify-center border border-hairline bg-carbon text-titanium"
            aria-label="Refresh queue"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {!current ? (
        <div className="border border-hairline bg-graphite py-16 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-bright" />
          <p className="mt-3 font-mono text-xs uppercase tracking-[0.2em] text-ink">
            Queue Clear — Zero {statusFilter} Captures
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.5fr_1fr]">
          {/* Left: High-Res Photo with Z Zoom & Watermark */}
          <div className="relative flex min-h-[320px] items-center justify-center overflow-hidden border border-hairline-active bg-black">
            {imgLoading && <Loader2 className="h-6 w-6 animate-spin text-muted" />}
            {imgError && (
              <div className="border border-crimson/60 bg-crimson/10 px-4 py-3 font-mono text-xs text-crimson-bright">
                {imgError}
              </div>
            )}
            {currentBlobUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={currentBlobUrl}
                alt={`Photo-tag ${current.id}`}
                onClick={() => setZoomed((v) => !v)}
                className={cn(
                  'mx-auto max-h-[540px] w-full cursor-zoom-in object-contain transition-transform duration-150',
                  zoomed && 'scale-150 cursor-zoom-out'
                )}
              />
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-15">
              <span className="-rotate-24 font-mono text-2xl font-black uppercase tracking-[0.25em] text-white">
                CONFIDENTIAL • REVIEWER ONLY
              </span>
            </div>
            {currentBlobUrl && (
              <button
                type="button"
                onClick={() => setZoomed((v) => !v)}
                className="absolute bottom-2 right-2 inline-flex items-center gap-1 border border-hairline bg-obsidian/85 px-2 py-1 font-mono text-[10px] uppercase text-ink"
              >
                <ZoomIn className="h-3 w-3" />
                [Z] {zoomed ? '1×' : '2×'}
              </button>
            )}
          </div>

          {/* Right: Telemetry, Conflicts & 1-2s Actions */}
          <div className="flex flex-col gap-3 border border-hairline bg-graphite p-4">
            {current.conflictFlags.length > 0 && (
              <div className="border border-crimson bg-crimson/15 p-2.5 text-xs text-crimson-bright">
                <p className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {current.conflictFlags.join(' • ')}
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 border-b border-hairline pb-3 text-xs">
              <div>
                <p className="font-mono text-[9px] uppercase text-muted">Hunter</p>
                <p className="font-bold text-ink">{current.hunterPublicCode}</p>
                <p className="truncate text-[11px] text-titanium">{current.hunterDisplayName}</p>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase text-muted">Server Time</p>
                <p className="tabular font-mono font-bold text-ink">
                  {formatTimeIST(current.serverReceivedAtMs)}
                </p>
                <p
                  className={cn(
                    'font-mono text-[9px] font-bold uppercase',
                    current.hunterGps.zoneStatus === 'CLEAR'
                      ? 'text-emerald-bright'
                      : current.hunterGps.zoneStatus === 'YELLOW_BUFFER'
                        ? 'text-amber-bright'
                        : current.hunterGps.zoneStatus === 'UNKNOWN'
                          ? 'text-muted'
                          : 'text-crimson-bright'
                  )}
                >
                  GPS: {current.hunterGps.zoneStatus}
                  {current.hunterGps.serverFixDistanceMismatchMeters
                    ? ` (Δ${current.hunterGps.serverFixDistanceMismatchMeters}m)`
                    : ''}
                </p>
              </div>
            </div>

            <div>
              <label className="font-mono text-[9px] uppercase text-muted">
                Target Bib (Editable before Approve)
              </label>
              <input
                type="text"
                value={bibOverride}
                onChange={(e) => setBibOverride(e.target.value.toUpperCase())}
                placeholder="BLK-042"
                className={cn(
                  'touch-target mt-1 w-full border bg-obsidian px-3 font-mono text-lg font-bold tracking-wider text-ink',
                  !current.claimedTargetPublicCode ? 'border-amber-signal' : 'border-hairline-active'
                )}
              />
              {current.targetLastKnownZone?.isExempt && (
                <p className="mt-1 font-mono text-[10px] font-bold uppercase text-amber-bright">
                  TARGET EXEMPT — CHECK BEFORE APPROVING!
                </p>
              )}
              {current.note && (
                <p className="mt-1 text-[11px] text-titanium">Hint: &ldquo;{current.note}&rdquo;</p>
              )}
            </div>

            {/* Primary 48px Action Buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide('APPROVE')}
                className="touch-target min-h-[48px] bg-emerald-signal font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-emerald-bright disabled:opacity-40"
              >
                {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : 'APPROVE [A]'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setRejectOpen((v) => !v)}
                className="touch-target min-h-[48px] border border-crimson bg-crimson/20 font-mono text-xs font-bold uppercase tracking-wider text-crimson-bright"
              >
                REJECT [R]
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide('ESCALATE')}
                className="touch-target min-h-[48px] border border-amber-signal/60 bg-amber-signal/10 font-mono text-[11px] font-bold uppercase text-amber-bright"
              >
                ESCALATE [E]
              </button>
              <button
                type="button"
                disabled={busy || role !== 'ADMIN'}
                onClick={() => setDqOpen((v) => !v)}
                className="touch-target min-h-[48px] border border-hairline-active bg-carbon font-mono text-[11px] font-bold uppercase text-ink disabled:opacity-35"
              >
                DQ [D]
              </button>
            </div>

            {rejectOpen && (
              <div className="grid grid-cols-2 gap-1.5 border-t border-hairline pt-2">
                {REJECT_CHIPS.map((c) => (
                  <button
                    key={c.reason}
                    type="button"
                    onClick={() => void decide('REJECT', { rejectReason: c.reason })}
                    className="border border-crimson/50 bg-obsidian px-2 py-2 font-mono text-[10px] uppercase text-crimson-bright hover:bg-crimson/20"
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}

            {dqOpen && role === 'ADMIN' && (
              <div className="grid grid-cols-2 gap-1.5 border-t border-hairline pt-2">
                {DQ_REASONS.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() =>
                      void decide('ISSUE_DQ', { dqTargetRole: 'TARGET', dqReason: d.id })
                    }
                    className="border border-crimson bg-crimson/15 px-2 py-2 font-mono text-[10px] uppercase text-ink hover:bg-crimson"
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            )}

            <p className="mt-auto text-center font-mono text-[9px] uppercase tracking-wider text-muted">
              Item {selectedIdx + 1} / {items.length} • Keys: [J] Next [K] Prev [Z] Zoom
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
