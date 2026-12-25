'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UserX,
  Zap,
} from 'lucide-react';
import { EvidenceLightboxModal } from '@/components/EvidenceLightboxModal';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import type {
  ComplianceEvidenceSettings,
  ComplianceReportView,
} from '@/types/game';

interface ComplianceCounts {
  all: number;
  open: number;
  warned: number;
  resolved: number;
  evidencePhotos?: number;
  evidenceTotalBytes?: number;
}

interface ComplianceQueueAdminProps {
  nowMs: number;
  onCountsChange?: (openCount: number) => void;
  onActionDone: (message: string, kind?: 'ok' | 'err') => void;
}

export function ComplianceQueueAdmin({
  nowMs,
  onCountsChange,
  onActionDone,
}: ComplianceQueueAdminProps) {
  const [filter, setFilter] = useState<'OPEN' | 'WARNED' | 'RESOLVED' | 'ALL'>('OPEN');
  const [reports, setReports] = useState<ComplianceReportView[]>([]);
  const [counts, setCounts] = useState<ComplianceCounts>({ all: 0, open: 0, warned: 0, resolved: 0 });
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [chimeEnabled, setChimeEnabled] = useState(false); // Defaults muted!
  const [settings, setSettings] = useState<ComplianceEvidenceSettings>({
    complianceEvidenceEnabled: true,
    compliancePhotoRequiredForBackQr: false,
    complianceAllowFileUpload: false,
    marshalCanViewEvidencePhotos: true,
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [purging, setPurging] = useState(false);
  const [lightboxReport, setLightboxReport] = useState<ComplianceReportView | null>(null);
  const prevOpenRef = useRef<number>(0);

  // Per-card options
  const [customMessages, setCustomMessages] = useState<Record<string, string>>({});
  const [broadcastChecks, setBroadcastChecks] = useState<Record<string, boolean>>({});
  const [falseReportChecks, setFalseReportChecks] = useState<Record<string, boolean>>({});

  const playChime = () => {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;
      gain.gain.value = 0.06;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
    } catch {
      // Ignore autoplay blocks
    }
  };

  const fetchQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: true;
        reports: ComplianceReportView[];
        counts: ComplianceCounts;
        complianceSettings?: ComplianceEvidenceSettings;
      }>(`/api/admin/compliance?status=${filter}`, { requireAuth: true });
      setReports(res.reports);
      setCounts(res.counts);
      if (res.complianceSettings) setSettings(res.complianceSettings);
      onCountsChange?.(res.counts.open);
      if (chimeEnabled && res.counts.open > prevOpenRef.current) {
        playChime();
      }
      prevOpenRef.current = res.counts.open;
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Failed to load compliance queue.', 'err');
    } finally {
      setLoading(false);
    }
  }, [filter, chimeEnabled, onCountsChange, onActionDone]);

  useEffect(() => {
    const pollIfVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void fetchQueue();
    };
    pollIfVisible();
    const id = setInterval(pollIfVisible, 12_000);
    document.addEventListener('visibilitychange', pollIfVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', pollIfVisible);
    };
  }, [fetchQueue]);

  const resolve = async (
    report: ComplianceReportView,
    action: 'WARN' | 'DISMISS' | 'DQ' | 'FORFEIT_TAG'
  ) => {
    if (action === 'DQ') {
      const ok = window.confirm(
        `Disqualify ${report.accused.displayName} and bridge the loop cleanly?\n\n• 0 tag points awarded\n• Public feed uses generic "Badge Compliance Violation"\n• Cannot be undone automatically.`
      );
      if (!ok) return;
    }
    if (action === 'FORFEIT_TAG') {
      const ok1 = window.confirm(
        `FORFEIT ELIMINATION: Award +1 tag to ${report.reporter?.displayName || 'the reporting hunter'} and eliminate ${report.accused.displayName}?`
      );
      if (!ok1) return;
      const ok2 = window.confirm(
        `Final confirmation: Confirm the hunter physically reached ${report.accused.displayName} outside a Safe Zone while the badge was hidden/removed.`
      );
      if (!ok2) return;
    }

    setBusyId(report.id);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/compliance/${report.id}/resolve`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            action,
            adminMessage: customMessages[report.id]?.trim() || undefined,
            broadcastReminder: Boolean(broadcastChecks[report.id]),
            flagFalseReport: Boolean(falseReportChecks[report.id]),
          }),
        }
      );
      onActionDone(res.message, 'ok');
      await fetchQueue();
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Action failed.', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const updateSetting = async (patch: Partial<ComplianceEvidenceSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    setSavingSettings(true);
    try {
      await apiFetch('/api/admin/compliance/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify(patch),
      });
      onActionDone('Compliance evidence settings updated.', 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Failed to save settings.', 'err');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDeletePhoto = async (report: ComplianceReportView) => {
    if (!window.confirm('Delete this confidential evidence photo permanently? The audit record will stay intact.')) {
      return;
    }
    try {
      await apiFetch(`/api/admin/compliance/${report.id}/evidence`, {
        method: 'DELETE',
        requireAuth: true,
      });
      onActionDone('Evidence photo deleted.', 'ok');
      setLightboxReport(null);
      await fetchQueue();
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Delete failed.', 'err');
    }
  };

  const handlePurgeAllEvidence = async () => {
    const count = counts.evidencePhotos ?? 0;
    if (!window.confirm(`Purge ALL ${count} confidential evidence photo(s)?`)) return;
    if (!window.confirm('FINAL CONFIRMATION: Permanently delete all stored compliance photos while keeping anonymized audit records?')) return;
    setPurging(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/compliance/purge-evidence',
        { method: 'POST', requireAuth: true }
      );
      onActionDone(res.message, 'ok');
      await fetchQueue();
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Purge failed.', 'err');
    } finally {
      setPurging(false);
    }
  };

  const elapsedLabel = (ts: number) => {
    if (!nowMs || ts > nowMs) return 'just now';
    const secs = Math.floor((nowMs - ts) / 1000);
    if (secs < 60) return `${secs}s ago`;
    return `${Math.floor(secs / 60)}m ${secs % 60}s ago`;
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Header + Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'OPEN', label: `Action Needed (${counts.open})` },
              { id: 'WARNED', label: `Warned (${counts.warned})` },
              { id: 'RESOLVED', label: `Resolved (${counts.resolved})` },
              { id: 'ALL', label: `All (${counts.all})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider transition',
                filter === f.id
                  ? f.id === 'OPEN'
                    ? 'border-crimson bg-crimson/20 text-crimson-bright'
                    : 'border-ink bg-ink text-obsidian'
                  : 'border-hairline bg-obsidian text-muted hover:text-ink'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setChimeEnabled((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1.5 border px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider',
              chimeEnabled
                ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                : 'border-hairline bg-obsidian text-muted'
            )}
          >
            {chimeEnabled ? <Bell className="h-3 w-3" /> : <BellOff className="h-3 w-3" />}
            Chime {chimeEnabled ? 'ON' : 'MUTED'}
          </button>
          <button
            type="button"
            onClick={() => void fetchQueue()}
            className="inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
            Sync
          </button>
        </div>
      </div>

      {/* Evidence Photo Settings & Post-Event Purge Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['complianceEvidenceEnabled', 'Photos Enabled'],
              ['complianceAllowFileUpload', 'Allow File Upload'],
              ['marshalCanViewEvidencePhotos', 'Marshal Can View'],
            ] as Array<[keyof ComplianceEvidenceSettings, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              disabled={savingSettings}
              onClick={() => void updateSetting({ [key]: !settings[key] })}
              className={cn(
                'border px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-wider',
                settings[key]
                  ? 'border-emerald-signal/60 bg-emerald-signal/10 text-emerald-bright'
                  : 'border-hairline bg-obsidian text-muted'
              )}
            >
              {label}: {settings[key] ? 'ON' : 'OFF'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="tabular font-mono text-[10px] text-muted">
            {counts.evidencePhotos ?? 0} PHOTO(S) •{' '}
            {((counts.evidenceTotalBytes ?? 0) / (1024 * 1024)).toFixed(2)} MB
          </span>
          <button
            type="button"
            disabled={purging || (counts.evidencePhotos ?? 0) === 0}
            onClick={() => void handlePurgeAllEvidence()}
            className="inline-flex items-center gap-1.5 border border-crimson/60 bg-crimson/10 px-3 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-35"
          >
            <Trash2 className="h-3 w-3" />
            {purging ? 'Purging...' : 'Purge All Photos'}
          </button>
        </div>
      </div>

      {/* Report Cards */}
      {loading && reports.length === 0 ? (
        <div className="border border-hairline bg-graphite py-12 text-center text-muted">
          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
        </div>
      ) : reports.length === 0 ? (
        <div className="border border-hairline bg-graphite p-10 text-center">
          <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-signal" />
          <p className="mt-2 font-mono text-xs uppercase tracking-wider text-titanium">
            No {filter === 'ALL' ? '' : filter.toLowerCase()} badge compliance reports
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {reports.map((r) => {
            const isResolved = r.status.startsWith('RESOLVED_');
            const isBusy = busyId === r.id;
            const targetAlreadyOut = r.accused.status !== 'ALIVE' && r.accused.status !== 'CHECKED_IN';
            const canForfeit = Boolean(
              !isResolved &&
                r.source === 'HUNTER_REPORT' &&
                r.reporter?.stillHuntsAccused &&
                r.accused.status === 'ALIVE'
            );

            return (
              <div
                key={r.id}
                className={cn(
                  'border bg-graphite p-4',
                  r.status === 'OPEN'
                    ? 'border-crimson/60'
                    : r.status === 'WARNED'
                      ? 'border-amber-signal/60'
                      : 'border-hairline'
                )}
              >
                {/* Top Metadata Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2.5">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
                    <span
                      className={cn(
                        'border px-2 py-0.5 font-semibold',
                        r.source === 'HUNTER_REPORT'
                          ? 'border-crimson/50 bg-crimson/10 text-crimson-bright'
                          : 'border-amber-signal/50 bg-amber-signal/10 text-amber-bright'
                      )}
                    >
                      {r.source === 'HUNTER_REPORT' ? 'HUNTER REPORT' : 'MARSHAL SPOT'}
                    </span>
                    <span className="border border-hairline bg-obsidian px-2 py-0.5 text-ink">
                      {r.reasonLabel}
                    </span>
                    {(r.severity === 'CRITICAL' || r.reason === 'UNAUTHORIZED_TRACKER') && (
                      <span className="border border-crimson bg-crimson px-2 py-0.5 font-bold text-ink animate-pulse">
                        CRITICAL
                      </span>
                    )}
                    {targetAlreadyOut && !isResolved && (
                      <span className="border border-hairline-active bg-carbon px-2 py-0.5 text-titanium">
                        TARGET ALREADY OUT
                      </span>
                    )}
                    {r.hunterWasEliminatedSince && (
                      <span className="border border-amber-signal/40 bg-amber-signal/10 px-2 py-0.5 text-amber-bright">
                        REPORTER NOW OUT
                      </span>
                    )}
                    {r.hasOfflineProof && (
                      <span className="border border-emerald-signal/40 bg-emerald-signal/10 px-2 py-0.5 text-emerald-bright">
                        PROOF READY
                      </span>
                    )}
                    {r.hasEvidencePhoto && (
                      <button
                        type="button"
                        onClick={() => setLightboxReport(r)}
                        className="inline-flex items-center gap-1 border border-amber-signal bg-amber-signal/20 px-2 py-0.5 font-bold text-amber-bright hover:bg-amber-signal hover:text-obsidian"
                      >
                        <Camera className="h-3 w-3" />
                        VIEW PHOTO
                      </button>
                    )}
                    {r.evidenceDuplicateOfReportId && (
                      <span className="border border-crimson bg-crimson/20 px-2 py-0.5 font-bold text-crimson-bright">
                        DUP HASH
                      </span>
                    )}
                  </div>
                  <div className="tabular font-mono text-[10px] text-muted">
                    {formatTimeIST(r.createdAtMs)} • {elapsedLabel(r.createdAtMs)}
                  </div>
                </div>

                {/* Body Grid */}
                <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_1fr]">
                  <div className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10px] uppercase text-muted">
                        ACCUSED:
                      </span>
                      <span className="font-bold text-ink">
                        #{String(r.accused.badgeNumber).padStart(3, '0')} {r.accused.displayName}
                      </span>
                      <span className="text-titanium">
                        {r.accused.branch} • {r.accused.year}
                      </span>
                      {r.accused.isDemo && (
                        <span className="border border-amber-signal/40 px-1 font-mono text-[8px] text-amber-bright">
                          DEMO
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                      <span className="border border-hairline bg-obsidian px-2 py-0.5 text-titanium">
                        {r.accused.status}
                      </span>
                      <span
                        className={cn(
                          'border px-2 py-0.5 font-semibold',
                          r.accused.badgeStrikes > 0
                            ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                            : 'border-hairline text-muted'
                        )}
                      >
                        STRIKE {r.accused.badgeStrikes}/2
                      </span>
                      {r.accused.activeWarningAcked !== null && (
                        <span className="text-titanium">
                          ACK: {r.accused.activeWarningAcked ? 'YES' : 'PENDING'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-titanium">
                      <strong className="font-mono text-[10px] uppercase text-muted">Sector: </strong>
                      {r.sectorName || 'Unspecified'}
                    </p>
                    {r.note && (
                      <p className="border border-hairline bg-obsidian px-3 py-2 text-xs text-ink">
                        {r.note}
                      </p>
                    )}
                  </div>

                  {/* Admin-Only Reporter Snapshot */}
                  <div className="space-y-1.5 border-l-0 border-hairline text-xs lg:border-l lg:pl-4">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
                      Reporter (Admin Eyes Only — Hidden From Accused)
                    </p>
                    <p className="font-medium text-ink">
                      {r.source === 'MARSHAL_SPOT'
                        ? `Marshal ${r.reporter?.marshalId || r.actionBy || 'Patrol'}`
                        : r.reporter?.displayName || 'Unknown'}
                    </p>
                    {r.source === 'HUNTER_REPORT' && (
                      <p className="font-mono text-[10px] text-titanium">
                        Status: {r.reporter?.status || '—'} • Still Hunts Accused:{' '}
                        <span
                          className={
                            r.reporter?.stillHuntsAccused
                              ? 'text-emerald-bright'
                              : 'text-amber-bright'
                          }
                        >
                          {r.reporter?.stillHuntsAccused ? 'YES' : 'NO'}
                        </span>
                      </p>
                    )}
                    {isResolved && (
                      <div className="mt-2 border border-hairline bg-obsidian p-2 font-mono text-[10px] text-titanium">
                        <span className="text-ink">{r.status}</span> by {r.actionBy || 'Admin'}
                        {r.actionNote ? ` — ${r.actionNote}` : ''}
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Controls */}
                {!isResolved && (
                  <div className="mt-4 space-y-3 border-t border-hairline pt-3">
                    <div className="grid gap-2 lg:grid-cols-[1fr_auto]">
                      <input
                        type="text"
                        maxLength={280}
                        value={customMessages[r.id] || ''}
                        onChange={(e) =>
                          setCustomMessages((m) => ({ ...m, [r.id]: e.target.value }))
                        }
                        placeholder="Optional sanitized Event Control warning message (never mentions reporter)..."
                        className="border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink outline-none focus:border-amber-signal"
                      />
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-titanium">
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={Boolean(broadcastChecks[r.id])}
                            onChange={(e) =>
                              setBroadcastChecks((m) => ({ ...m, [r.id]: e.target.checked }))
                            }
                          />
                          Post anonymous feed reminder
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={Boolean(falseReportChecks[r.id])}
                            onChange={(e) =>
                              setFalseReportChecks((m) => ({ ...m, [r.id]: e.target.checked }))
                            }
                          />
                          Flag false report
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void resolve(r, 'DISMISS')}
                        className="touch-target border border-hairline-active bg-carbon px-3.5 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-titanium hover:border-ink hover:text-ink disabled:opacity-40"
                      >
                        Dismiss
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void resolve(r, 'WARN')}
                        className="touch-target inline-flex items-center gap-1.5 bg-amber-signal px-3.5 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                        Send Warning (+1 Strike)
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void resolve(r, 'DQ')}
                        className="touch-target inline-flex items-center gap-1.5 border border-crimson bg-crimson/15 px-3.5 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
                      >
                        <UserX className="h-3.5 w-3.5" />
                        Disqualify & Bridge (0 pts)
                      </button>

                      <button
                        type="button"
                        disabled={isBusy || !canForfeit}
                        title={
                          canForfeit
                            ? 'Awards +1 tag to hunter and inherits target'
                            : 'Only enabled when reporting hunter is still ALIVE and actively hunts accused'
                        }
                        onClick={() => void resolve(r, 'FORFEIT_TAG')}
                        className="touch-target inline-flex items-center gap-1.5 bg-crimson px-3.5 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:bg-crimson-bright disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Zap className="h-3.5 w-3.5" />
                        Forfeit Tag to Hunter (+1)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="font-mono text-[10px] text-muted">
        <AlertTriangle className="mr-1 inline h-3 w-3" />
        Open or warned compliance reports and evidence photos are strictly hidden from `/display` and from the accused player&apos;s `players_private` doc.
      </p>

      <EvidenceLightboxModal
        report={lightboxReport}
        mode="ADMIN"
        onClose={() => setLightboxReport(null)}
        onAdminAction={(rep, action) => {
          setLightboxReport(null);
          void resolve(rep, action);
        }}
        onDeletePhoto={(rep) => void handleDeletePhoto(rep)}
      />
    </div>
  );
}
