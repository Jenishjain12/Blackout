'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  ShieldAlert,
  Trash2,
  UserX,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getIdTokenOrNull } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import type { ComplianceReportView } from '@/types/game';

interface EvidenceLightboxModalProps {
  report: ComplianceReportView | null;
  mode: 'ADMIN' | 'MARSHAL';
  onClose: () => void;
  onAdminAction?: (
    report: ComplianceReportView,
    action: 'WARN' | 'DISMISS' | 'DQ' | 'FORFEIT_TAG'
  ) => void;
  onDeletePhoto?: (report: ComplianceReportView) => void;
}

/**
 * Authenticated evidence photo lightbox. Fetches raw bytes from hardened
 * `/api/admin|marshal/compliance/[id]/evidence` endpoints using Bearer auth
 * (Admin) or httpOnly cookie (Marshal) — zero base64 embedded in queue JSON.
 */
export function EvidenceLightboxModal({
  report,
  mode,
  onClose,
  onAdminAction,
  onDeletePhoto,
}: EvidenceLightboxModalProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!report) return;
    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setBlobUrl(null);
    setZoomed(false);

    (async () => {
      try {
        const headers: Record<string, string> = {};
        if (mode === 'ADMIN') {
          const token = await getIdTokenOrNull();
          if (token) headers.Authorization = `Bearer ${token}`;
        }
        const endpoint =
          mode === 'ADMIN'
            ? `/api/admin/compliance/${report.id}/evidence`
            : `/api/marshal/compliance/${report.id}/evidence`;
        const res = await fetch(endpoint, { headers, cache: 'no-store' });
        if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errJson?.error || `Failed to load photo (${res.status}).`);
        }
        const blob = await res.blob();
        createdUrl = URL.createObjectURL(blob);
        if (active) setBlobUrl(createdUrl);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Unable to load evidence photo.');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [report, mode]);

  if (!report) return null;

  const isResolved = report.status.startsWith('RESOLVED_');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden border border-hairline-active bg-graphite text-ink lg:flex-row"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Photo viewport */}
        <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-auto bg-obsidian p-4">
          {loading && <Loader2 className="h-6 w-6 animate-spin text-muted" />}
          {error && (
            <div className="border border-crimson/60 bg-crimson/10 px-4 py-3 font-mono text-xs text-crimson-bright">
              {error}
            </div>
          )}
          {blobUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={blobUrl}
              alt="Confidential compliance evidence"
              className={cn(
                'transition-transform duration-200',
                zoomed ? 'max-h-none max-w-none scale-[1.8] cursor-zoom-out' : 'max-h-[70vh] w-auto cursor-zoom-in object-contain'
              )}
              onClick={() => setZoomed((z) => !z)}
            />
          )}

          {/* Discreet anti-shoulder-surf watermark overlay */}
          <div className="pointer-events-none absolute left-3 top-3 border border-crimson/40 bg-obsidian/80 px-2.5 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-crimson-bright">
            CONFIDENTIAL • EVENT CONTROL ONLY
          </div>

          {blobUrl && (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="absolute bottom-3 right-3 flex h-10 items-center gap-1.5 border border-hairline-active bg-obsidian/90 px-3 font-mono text-[10px] uppercase tracking-wider text-ink hover:border-ink"
            >
              {zoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
              {zoomed ? 'Fit' : '2× Zoom'}
            </button>
          )}
        </div>

        {/* Right: Metadata & Actions */}
        <aside className="flex w-full shrink-0 flex-col justify-between border-t border-hairline bg-graphite p-4 lg:w-80 lg:border-l lg:border-t-0">
          <div className="flex flex-col gap-3 overflow-y-auto">
            <div className="flex items-start justify-between gap-2 border-b border-hairline pb-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-amber-bright">
                  BLK-{String(report.accused.badgeNumber).padStart(3, '0')} • {report.accused.status}
                </p>
                <h3 className="mt-0.5 text-base font-bold text-ink">
                  {report.accused.displayName}
                </h3>
                <p className="font-mono text-[10px] text-muted">
                  {report.accused.branch} / {report.accused.year} • STRIKE {report.accused.badgeStrikes}/2
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close evidence viewer"
                className="flex h-10 w-10 items-center justify-center border border-hairline bg-carbon text-titanium hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {mode === 'ADMIN' && report.evidenceDuplicateOfReportId && (
              <div className="flex items-start gap-2 border border-amber-signal bg-amber-signal/15 p-2.5 font-mono text-[10px] text-amber-bright">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Duplicate image hash detected — check report #
                  {report.evidenceDuplicateOfReportId.slice(0, 8)}!
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
              <div className="border border-hairline bg-obsidian p-2">
                <p className="text-muted">REASON</p>
                <p className="mt-0.5 font-semibold text-ink">{report.reasonLabel}</p>
              </div>
              <div className="border border-hairline bg-obsidian p-2">
                <p className="text-muted">SOURCE</p>
                <p className="mt-0.5 font-semibold text-amber-bright">
                  {report.evidenceCaptureSource || 'LIVE_CAMERA'}
                </p>
              </div>
              <div className="border border-hairline bg-obsidian p-2">
                <p className="text-muted">SECTOR</p>
                <p className="mt-0.5 text-ink">{report.sectorName || 'Unspecified'}</p>
              </div>
              <div className="border border-hairline bg-obsidian p-2">
                <p className="text-muted">SIZE / TIME</p>
                <p className="tabular mt-0.5 text-ink">
                  {report.evidenceByteSize ? `${Math.round(report.evidenceByteSize / 1024)} KB` : '—'} •{' '}
                  {formatTimeIST(report.createdAtMs)}
                </p>
              </div>
            </div>

            {report.note && (
              <div className="border border-hairline bg-obsidian p-2.5">
                <p className="font-mono text-[9px] uppercase tracking-wider text-muted">
                  Reporter Note (Confidential)
                </p>
                <p className="mt-1 text-xs text-titanium">{report.note}</p>
              </div>
            )}
          </div>

          {mode === 'ADMIN' && (
            <div className="mt-4 flex flex-col gap-2 border-t border-hairline pt-3">
              {!isResolved && onAdminAction && (
                <>
                  <button
                    type="button"
                    onClick={() => onAdminAction(report, 'WARN')}
                    className="flex h-11 items-center justify-center gap-1.5 border border-amber-signal bg-amber-signal/20 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Issue Warning (+1 Strike)
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onAdminAction(report, 'DISMISS')}
                      className="h-11 border border-hairline-active bg-obsidian font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdminAction(report, 'DQ')}
                      className="flex h-11 items-center justify-center gap-1 border border-crimson/70 bg-crimson/15 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink"
                    >
                      <UserX className="h-3 w-3" />
                      DQ &amp; Bridge
                    </button>
                  </div>
                  {report.source === 'HUNTER_REPORT' && report.reporter?.stillHuntsAccused && (
                    <button
                      type="button"
                      onClick={() => onAdminAction(report, 'FORFEIT_TAG')}
                      className="flex h-11 items-center justify-center gap-1.5 bg-crimson font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:bg-crimson-bright"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      Forfeit Tag to Hunter
                    </button>
                  )}
                </>
              )}
              {onDeletePhoto && report.hasEvidencePhoto && (
                <button
                  type="button"
                  onClick={() => onDeletePhoto(report)}
                  className="flex h-10 items-center justify-center gap-1.5 border border-hairline bg-obsidian font-mono text-[10px] uppercase tracking-wider text-muted hover:border-crimson hover:text-crimson-bright"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete Photo Only
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
