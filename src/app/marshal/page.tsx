'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Flag,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldAlert,
  UserCheck,
  UserMinus,
  X,
} from 'lucide-react';
import { QrScannerView } from '@/components/QrScannerModal';
import { EvidenceCaptureBox } from '@/components/EvidenceCaptureBox';
import { EvidenceLightboxModal } from '@/components/EvidenceLightboxModal';
import type { CompressedEvidenceResult } from '@/lib/evidence-image';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { COMPLIANCE_REASON_LABELS } from '@/lib/constants';
import { cn, formatTimeIST } from '@/lib/cn';
import type {
  ComplianceReason,
  ComplianceReportView,
  DisputeDoc,
  PlayerStatus,
} from '@/types/game';

interface MarshalPlayerRow {
  playerId: string;
  badgeNumber: number;
  displayName: string;
  branch: string;
  year: string;
  rollOrRegNo: string;
  joinCode: string;
  status: PlayerStatus;
  claimed: boolean;
  rulesAccepted: boolean;
  tagsCount: number;
  isPingExposed: boolean;
  lastSectorName: string | null;
  lastCheckInWaveNumber: number;
  badgeStrikes?: number;
  hasActiveWarning?: boolean;
  publicCode?: string;
  badgeUnreadableNeedsReprint?: boolean;
  livenessState?: string;
  gpsOffExpiresAtMs?: number | null;
  livenessExemptUntilMs?: number | null;
  livenessExemptReason?: string | null;
}

export default function MarshalPage() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [marshalId, setMarshalId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<'LOOKUP' | 'MANUAL_TAG' | 'COMPLIANCE' | 'RESTRICTED' | 'DISPUTES'>('LOOKUP');
  const [restrictedList, setRestrictedList] = useState<
    Array<{
      playerId: string;
      publicCode: string;
      displayName: string;
      branch: string;
      year: string;
      restrictionCount: number;
      restriction: {
        zoneName: string;
        triggeredAtMs: number;
        accuracyMeters: number;
        appealNote?: string | null;
        appealStatus?: string;
      } | null;
      lastLocation: {
        accuracyMeters: number;
        serverUpdatedAtMs: number;
      } | null;
    }>
  >([]);
  const [releaseBusyId, setReleaseBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [players, setPlayers] = useState<MarshalPlayerRow[]>([]);
  const [disputes, setDisputes] = useState<DisputeDoc[]>([]);
  const [complianceReports, setComplianceReports] = useState<ComplianceReportView[]>([]);
  const [openComplianceCount, setOpenComplianceCount] = useState(0);
  const [complianceBusyId, setComplianceBusyId] = useState<string | null>(null);
  const [flagPlayerId, setFlagPlayerId] = useState('');
  const [flagReason, setFlagReason] = useState<ComplianceReason>('BACK_QR_REMOVED');
  const [flagNote, setFlagNote] = useState('');
  const [flagEvidence, setFlagEvidence] = useState<CompressedEvidenceResult | null>(null);
  const [flagImmediateWarn, setFlagImmediateWarn] = useState(true);
  const [flagBusy, setFlagBusy] = useState(false);
  const [marshalLightboxReport, setMarshalLightboxReport] = useState<ComplianceReportView | null>(null);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  // Manual Tag form
  const [hunterPlayerId, setHunterPlayerId] = useState('');
  const [targetCode, setTargetCode] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualBusy, setManualBusy] = useState(false);

  const showToast = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    fetch('/api/marshal/auth')
      .then((r) => r.json())
      .then((d: { authenticated?: boolean; marshalId?: string }) => {
        if (d.authenticated) {
          setAuthenticated(true);
          setMarshalId(d.marshalId ?? 'MARSHAL');
        }
      })
      .finally(() => setAuthChecked(true));
  }, []);

  const fetchLookup = useCallback(async (search: string) => {
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: true; players: MarshalPlayerRow[] }>(
        `/api/marshal/lookup?code=${encodeURIComponent(search)}`
      );
      setPlayers(res.players);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Lookup failed.', 'err');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDisputes = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: true; disputes: DisputeDoc[] }>(
        '/api/marshal/disputes'
      );
      setDisputes(res.disputes);
    } catch {
      // ignore
    }
  }, []);

  const fetchCompliance = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: true;
        reports: ComplianceReportView[];
        openCount: number;
      }>('/api/marshal/compliance');
      setComplianceReports(res.reports);
      setOpenComplianceCount(res.openCount);
    } catch {
      // ignore
    }
  }, []);

  const fetchRestricted = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: true;
        restricted: typeof restrictedList;
      }>('/api/marshal/restricted');
      setRestrictedList(res.restricted);
    } catch {
      // ignore
    }
  }, []);

  const handleReleaseRestricted = async (playerId: string) => {
    setReleaseBusyId(playerId);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/marshal/players/${playerId}/release`,
        { method: 'POST', body: JSON.stringify({ note: 'Verified safe outside Red Zone.' }) }
      );
      showToast(res.message);
      void fetchRestricted();
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Release failed.', 'err');
    } finally {
      setReleaseBusyId(null);
    }
  };

  useEffect(() => {
    if (!authenticated) return;
    void fetchLookup('');
    void fetchDisputes();
    void fetchCompliance();
    void fetchRestricted();
  }, [authenticated, fetchLookup, fetchDisputes, fetchCompliance, fetchRestricted]);

  const handleMarshalSpotFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flagPlayerId || flagBusy) return;
    setFlagBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/marshal/compliance/flag',
        {
          method: 'POST',
          body: JSON.stringify({
            playerId: flagPlayerId,
            reason: flagReason,
            note: flagNote.trim(),
            issueImmediateWarning: flagImmediateWarn,
            ...(flagEvidence
              ? {
                  evidence: {
                    mimeType: flagEvidence.mimeType,
                    base64: flagEvidence.base64,
                    width: flagEvidence.width,
                    height: flagEvidence.height,
                    captureSource: flagEvidence.captureSource,
                  },
                }
              : {}),
          }),
        }
      );
      showToast(res.message);
      setFlagNote('');
      setFlagEvidence(null);
      setFlagPlayerId('');
      void fetchCompliance();
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Spot flag failed.', 'err');
    } finally {
      setFlagBusy(false);
    }
  };

  const handleMarshalWarnReport = async (reportId: string) => {
    setComplianceBusyId(reportId);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/marshal/compliance/${reportId}/warn`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      showToast(res.message);
      void fetchCompliance();
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Warning failed.', 'err');
    } finally {
      setComplianceBusyId(null);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await apiFetch<{ ok: true; marshalId: string }>('/api/marshal/auth', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      setAuthenticated(true);
      setMarshalId(res.marshalId);
      setPin('');
    } catch (err) {
      const e = err as ApiFetchError;
      setLoginError(e.message || 'Invalid PIN.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/marshal/auth', { method: 'DELETE' });
    setAuthenticated(false);
    setMarshalId(null);
  };

  const toggleCheckIn = async (p: MarshalPlayerRow) => {
    try {
      const next = p.status !== 'CHECKED_IN';
      await apiFetch('/api/marshal/checkin', {
        method: 'POST',
        body: JSON.stringify({ playerId: p.playerId, checkedIn: next }),
      });
      showToast(`${p.displayName} marked ${next ? 'CHECKED IN' : 'REGISTERED'}.`);
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Check-in update failed.', 'err');
    }
  };

  const resetDevice = async (p: MarshalPlayerRow) => {
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/marshal/reset-device',
        {
          method: 'POST',
          body: JSON.stringify({ playerId: p.playerId }),
        }
      );
      showToast(res.message);
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Reset failed.', 'err');
    }
  };

  const flagBadgeUnreadable = async (p: MarshalPlayerRow) => {
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/marshal/flag-unreadable',
        {
          method: 'POST',
          body: JSON.stringify({ playerId: p.playerId }),
        }
      );
      showToast(res.message);
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Failed to flag unreadable badge.', 'err');
    }
  };

  const reissueBadge = async (p: MarshalPlayerRow) => {
    if (
      !window.confirm(
        `Reissue badge for ${p.displayName} (${p.publicCode || '#' + p.badgeNumber})?\n\nOld QR & backup code will be permanently revoked.`
      )
    ) {
      return;
    }
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/marshal/reissue-badge',
        {
          method: 'POST',
          body: JSON.stringify({ playerId: p.playerId, reason: 'UNREADABLE_REPRINT' }),
        }
      );
      showToast(res.message);
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Reissue failed.', 'err');
    }
  };

  const handleManualTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hunterPlayerId || !targetCode.trim()) return;
    setManualBusy(true);
    try {
      const res = await apiFetch<{
        ok: true;
        eliminatedTargetName: string;
        newTargetName: string | null;
      }>('/api/marshal/manual-tag', {
        method: 'POST',
        body: JSON.stringify({
          hunterPlayerId,
          targetVerificationCode: targetCode.trim(),
          note: manualNote.trim() || undefined,
        }),
      });
      showToast(`Manual tag logged: ${res.eliminatedTargetName} eliminated.`);
      setTargetCode('');
      setManualNote('');
      void fetchLookup(query);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Manual tag failed.', 'err');
    } finally {
      setManualBusy(false);
    }
  };

  if (!authChecked) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian text-titanium">
        <Loader2 className="h-6 w-6 animate-spin" />
        <EvidenceLightboxModal
        report={marshalLightboxReport}
        mode="MARSHAL"
        onClose={() => setMarshalLightboxReport(null)}
      />
    </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="bg-tactical-grid flex min-h-screen flex-col items-center justify-center bg-obsidian px-4">
        <div className="w-full max-w-sm border border-hairline bg-graphite p-6">
          <div className="flex items-center gap-2 text-amber-bright">
            <KeyRound className="h-4 w-4" />
            <span className="font-mono text-xs font-semibold uppercase tracking-[0.2em]">
              Volunteer Marshal Console
            </span>
          </div>
          <p className="mt-2 text-xs text-muted">
            Enter your event-shift Marshal PIN to check in badges, reset phones, or log offline tags.
          </p>

          {loginError && (
            <div className="mt-4 border border-crimson/60 bg-crimson/10 p-3 text-xs text-crimson-bright">
              {loginError}
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-5 flex flex-col gap-3">
            <input
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Marshal PIN"
              autoFocus
              className="touch-target border border-hairline-active bg-obsidian px-4 py-3 text-center font-mono text-2xl tracking-[0.35em] text-ink outline-none focus:border-amber-signal"
            />
            <button
              type="submit"
              disabled={loginBusy || pin.trim().length < 4}
              className="touch-target bg-amber-signal py-3 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-obsidian hover:bg-amber-bright disabled:opacity-40"
            >
              {loginBusy ? 'Verifying...' : 'Unlock Console'}
            </button>
          </form>

          <Link
            href="/"
            className="mt-4 block text-center font-mono text-[10px] uppercase tracking-wider text-muted hover:text-ink"
          >
            ← Back to Entry Gate
          </Link>
        </div>
        <EvidenceLightboxModal
        report={marshalLightboxReport}
        mode="MARSHAL"
        onClose={() => setMarshalLightboxReport(null)}
      />
    </main>
    );
  }

  const aliveOptions = players.filter((p) => p.status === 'ALIVE');

  return (
    <main className="min-h-screen bg-obsidian pb-12 text-ink">
      {/* Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-hairline bg-graphite px-4 py-3">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
            Marshal Field Console
          </p>
          <p className="font-mono text-[10px] uppercase tracking-wider text-amber-bright">
            SIGNED IN: {marshalId}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/marshal/reviews"
            className="touch-target flex items-center gap-1.5 border border-crimson/60 bg-crimson/15 px-3 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright"
          >
            Photo Review
          </Link>
          <Link
            href="/marshal/passes"
            className="touch-target flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-3 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright"
          >
            Pass Scanner
          </Link>
          <button
            type="button"
            onClick={handleLogout}
          className="touch-target flex items-center gap-1.5 border border-hairline bg-carbon px-3 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
        >
          <LogOut className="h-3.5 w-3.5" />
          Lock
        </button>
        </div>
      </header>

      {/* 5 Big Thumb-Friendly Tabs */}
      <nav className="grid grid-cols-5 border-b border-hairline bg-obsidian">
        <button
          type="button"
          onClick={() => setTab('LOOKUP')}
          className={cn(
            'touch-target border-b-2 py-3 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]',
            tab === 'LOOKUP'
              ? 'border-amber-signal bg-graphite text-ink'
              : 'border-transparent text-muted'
          )}
        >
          Lookup
        </button>
        <button
          type="button"
          onClick={() => setTab('MANUAL_TAG')}
          className={cn(
            'touch-target border-b-2 py-3 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]',
            tab === 'MANUAL_TAG'
              ? 'border-crimson bg-graphite text-ink'
              : 'border-transparent text-muted'
          )}
        >
          Tag
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('COMPLIANCE');
            void fetchCompliance();
          }}
          className={cn(
            'touch-target border-b-2 py-3 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]',
            tab === 'COMPLIANCE'
              ? 'border-amber-signal bg-graphite text-ink'
              : 'border-transparent text-muted'
          )}
        >
          Badges{openComplianceCount > 0 ? ` (${openComplianceCount})` : ''}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('RESTRICTED');
            void fetchRestricted();
          }}
          className={cn(
            'touch-target border-b-2 py-3 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]',
            tab === 'RESTRICTED'
              ? 'border-crimson bg-graphite text-ink'
              : 'border-transparent text-muted'
          )}
        >
          Red Zone{restrictedList.length > 0 ? ` (${restrictedList.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('DISPUTES');
            void fetchDisputes();
          }}
          className={cn(
            'touch-target border-b-2 py-3 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]',
            tab === 'DISPUTES'
              ? 'border-amber-signal bg-graphite text-ink'
              : 'border-transparent text-muted'
          )}
        >
          Disp ({disputes.filter((d) => d.status === 'OPEN').length})
        </button>
      </nav>

      {/* Toast */}
      {toast && (
        <div
          className={cn(
            'mx-auto mt-3 max-w-lg border px-4 py-2.5 text-xs',
            toast.kind === 'ok'
              ? 'border-emerald-signal bg-emerald-signal/10 text-emerald-bright'
              : 'border-crimson bg-crimson/10 text-crimson-bright'
          )}
        >
          {toast.kind === 'ok' ? (
            <CheckCircle2 className="mr-1.5 inline h-3.5 w-3.5" />
          ) : (
            <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
          )}
          {toast.text}
        </div>
      )}

      <div className="mx-auto max-w-lg px-4 pt-4">
        {/* TAB 1: LOOKUP & CHECK-IN */}
        {tab === 'LOOKUP' && (
          <div className="flex flex-col gap-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchLookup(query);
              }}
              className="flex gap-2"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Name, badge #, or 6-char code"
                  className="touch-target w-full border border-hairline-active bg-graphite pl-9 pr-3 text-xs text-ink outline-none focus:border-ink"
                />
              </div>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                aria-label="Scan player badge QR"
                className="touch-target flex items-center justify-center border border-hairline-active bg-carbon px-3 text-ink"
              >
                <Camera className="h-4 w-4" />
              </button>
              <button
                type="submit"
                className="touch-target bg-ink px-4 font-mono text-xs font-semibold uppercase text-obsidian"
              >
                Go
              </button>
            </form>

            <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
              Secret cycle pairs are hidden from volunteers for anti-leak integrity.
            </p>

            {loading ? (
              <div className="py-10 text-center text-muted">
                <Loader2 className="mx-auto h-5 w-5 animate-spin" />
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {players.map((p) => (
                  <div key={p.playerId} className="border border-hairline bg-graphite p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="tabular font-mono text-[10px] text-muted">
                            {p.publicCode || `BLK-${String(p.badgeNumber).padStart(3, '0')}`}
                          </span>
                          <h3 className="text-sm font-bold text-ink">{p.displayName}</h3>
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] uppercase text-titanium">
                          {p.branch} • {p.year} YR • CODE: {p.joinCode}
                        </p>
                        {p.badgeUnreadableNeedsReprint && (
                          <p className="mt-1 font-mono text-[9px] uppercase text-amber-bright">
                            FLAGGED: BADGE_UNREADABLE_NEEDS_REPRINT
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span
                          className={cn(
                            'border px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider',
                            p.status === 'ALIVE'
                              ? 'border-emerald-signal/50 text-emerald-bright'
                              : p.status === 'CHECKED_IN'
                                ? 'border-amber-signal/50 text-amber-bright'
                                : p.status === 'ELIMINATED' || p.status === 'DISQUALIFIED'
                                  ? 'border-crimson/50 text-crimson-bright'
                                  : 'border-hairline text-muted'
                          )}
                        >
                          {p.status}
                        </span>
                        {(p.badgeStrikes ?? 0) > 0 && (
                          <span className="border border-amber-signal bg-amber-signal/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-bright">
                            STRIKE {p.badgeStrikes}/2
                          </span>
                        )}
                        {p.status === 'ALIVE' && p.livenessState && p.livenessState !== 'ONLINE_ACTIVE' && (
                          <span
                            className={cn(
                              'border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase',
                              p.livenessState === 'GPS_OFF'
                                ? 'border-amber-signal text-amber-bright'
                                : p.livenessState === 'EXEMPT'
                                  ? 'border-hairline-active text-ink'
                                  : 'border-crimson text-crimson-bright'
                            )}
                          >
                            {p.livenessState.replace('_', ' ')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
                      {(p.status === 'REGISTERED' || p.status === 'CHECKED_IN') && (
                        <button
                          type="button"
                          onClick={() => void toggleCheckIn(p)}
                          className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-emerald-signal/50 bg-emerald-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-bright"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          {p.status === 'CHECKED_IN' ? 'Undo Check-In' : 'Mark Checked In'}
                        </button>
                      )}

                      {(p.status === 'ALIVE' || p.status === 'CHECKED_IN') && (
                        <button
                          type="button"
                          onClick={() => {
                            setFlagPlayerId(p.playerId);
                            setTab('COMPLIANCE');
                            void fetchCompliance();
                          }}
                          className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-amber-signal/50 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Flag Badge
                        </button>
                      )}

                      {(p.status === 'ALIVE' || p.status === 'CHECKED_IN') && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const res = await apiFetch<{ ok: true; message: string }>(
                                `/api/admin/players/${p.playerId}/liveness-exempt`,
                                {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    durationMinutes: 5,
                                    reason: 'PHONE_SWAP',
                                  }),
                                }
                              );
                              showToast(res.message);
                              void fetchLookup(query);
                            } catch (err) {
                              const e = err as ApiFetchError;
                              showToast(e.message || 'Exemption failed.', 'err');
                            }
                          }}
                          className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-amber-signal/50 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright"
                        >
                          5m Swap Exempt
                        </button>
                      )}

                      {(p.status === 'ALIVE' || p.status === 'CHECKED_IN') && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const res = await apiFetch<{ ok: true; message: string }>(
                                `/api/marshal/players/${p.playerId}/safe-zone-exempt`,
                                {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    durationMinutes: 10,
                                    reason: 'WASHROOM',
                                  }),
                                }
                              );
                              showToast(res.message);
                            } catch (err) {
                              const e = err as ApiFetchError;
                              showToast(e.message || 'Exemption failed.', 'err');
                            }
                          }}
                          className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-emerald-signal/50 bg-emerald-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-bright"
                        >
                          Exempt 10m
                        </button>
                      )}

                      {p.claimed && (
                        <button
                          type="button"
                          onClick={() => void resetDevice(p)}
                          className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-titanium hover:text-ink"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Reset Device
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void flagBadgeUnreadable(p)}
                        className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-hairline bg-obsidian px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
                      >
                        Needs Reprint
                      </button>

                      <button
                        type="button"
                        onClick={() => void reissueBadge(p)}
                        className="touch-target flex flex-1 items-center justify-center gap-1.5 border border-crimson/50 bg-crimson/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-crimson-bright"
                      >
                        Reissue Badge
                      </button>
                    </div>
                  </div>
                ))}
                {players.length === 0 && (
                  <p className="py-10 text-center text-xs text-muted">
                    No matching players found.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: OFFLINE / DEAD-PHONE MANUAL TAG */}
        {tab === 'MANUAL_TAG' && (
          <form
            onSubmit={handleManualTag}
            className="flex flex-col gap-4 border border-hairline bg-graphite p-5"
          >
            <div>
              <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-crimson-bright">
                Offline / Dead-Phone Manual Tag
              </h2>
              <p className="mt-1 text-xs text-muted">
                Inspect the target&apos;s physical badge flap, select the hunter, and enter the target&apos;s 4-digit backup code. Logged under Marshal {marshalId}.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Hunter (Alive)
              </label>
              <select
                required
                value={hunterPlayerId}
                onChange={(e) => setHunterPlayerId(e.target.value)}
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              >
                <option value="">Select Hunter...</option>
                {aliveOptions.map((p) => (
                  <option key={p.playerId} value={p.playerId}>
                    #{String(p.badgeNumber).padStart(3, '0')} — {p.displayName} ({p.branch})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Target&apos;s 4-Digit Backup Code or Tag QR
              </label>
              <input
                type="text"
                required
                value={targetCode}
                onChange={(e) => setTargetCode(e.target.value)}
                placeholder="e.g. 4829"
                className="touch-target border border-hairline-active bg-obsidian px-3 font-mono text-lg tracking-[0.25em] text-ink outline-none focus:border-crimson"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Incident Note (Optional)
              </label>
              <input
                type="text"
                value={manualNote}
                onChange={(e) => setManualNote(e.target.value)}
                placeholder="Hunter phone battery dead near OAT"
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={manualBusy || !hunterPlayerId || !targetCode.trim()}
              className="touch-target flex items-center justify-center gap-2 bg-crimson py-3 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink hover:bg-crimson-bright disabled:opacity-40"
            >
              <UserMinus className="h-4 w-4" />
              {manualBusy ? 'Recording...' : 'Verify & Execute Manual Tag'}
            </button>
          </form>
        )}

        {/* TAB 3: BADGE COMPLIANCE & SPOT-FLAG */}
        {tab === 'COMPLIANCE' && (
          <div className="flex flex-col gap-4">
            {/* Spot Flag Form */}
            <form
              onSubmit={handleMarshalSpotFlag}
              className="flex flex-col gap-3 border border-hairline bg-graphite p-4"
            >
              <div className="flex items-center gap-2 text-amber-bright">
                <ShieldAlert className="h-4 w-4" />
                <span className="font-mono text-xs font-semibold uppercase tracking-[0.16em]">
                  Flag Player Manually (Patrol Spot)
                </span>
              </div>

              <select
                required
                value={flagPlayerId}
                onChange={(e) => setFlagPlayerId(e.target.value)}
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              >
                <option value="">Select Player...</option>
                {players
                  .filter((p) => p.status === 'ALIVE' || p.status === 'CHECKED_IN')
                  .map((p) => (
                    <option key={p.playerId} value={p.playerId}>
                      #{String(p.badgeNumber).padStart(3, '0')} — {p.displayName} (Strike {p.badgeStrikes ?? 0}/2)
                    </option>
                  ))}
              </select>

              <select
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value as ComplianceReason)}
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              >
                {(Object.keys(COMPLIANCE_REASON_LABELS) as ComplianceReason[]).map((k) => (
                  <option key={k} value={k}>
                    {COMPLIANCE_REASON_LABELS[k]}
                  </option>
                ))}
              </select>

              <input
                type="text"
                maxLength={280}
                value={flagNote}
                onChange={(e) => setFlagNote(e.target.value)}
                placeholder="Brief observation (e.g., back QR covered by bag strap near OAT)..."
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              />

              <EvidenceCaptureBox
                value={flagEvidence}
                onChange={setFlagEvidence}
                disabled={flagBusy}
                label="Attach Back-Angle Photo (Optional)"
              />

              <label className="flex items-center gap-2 text-xs text-titanium">
                <input
                  type="checkbox"
                  checked={flagImmediateWarn}
                  onChange={(e) => setFlagImmediateWarn(e.target.checked)}
                />
                Issue anonymous Strike 1 warning immediately
              </label>

              <button
                type="submit"
                disabled={flagBusy || !flagPlayerId}
                className="touch-target bg-amber-signal py-3 font-mono text-xs font-bold uppercase tracking-[0.16em] text-obsidian disabled:opacity-40"
              >
                {flagBusy ? 'Submitting...' : 'Submit Compliance Flag'}
              </button>
            </form>

            {/* Open / Warned Queue */}
            <div className="flex flex-col gap-2.5">
              {complianceReports.map((r) => (
                <div
                  key={r.id}
                  className={cn(
                    'border bg-graphite p-4',
                    r.status === 'OPEN' ? 'border-crimson/60' : 'border-amber-signal/50'
                  )}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider">
                    <span className="text-amber-bright">{r.reasonLabel}</span>
                    <span className="tabular text-muted">{formatTimeIST(r.createdAtMs)}</span>
                  </div>
                  <p className="mt-1.5 text-sm font-bold text-ink">
                    #{String(r.accused.badgeNumber).padStart(3, '0')} {r.accused.displayName}
                  </p>
                  <p className="font-mono text-[10px] text-titanium">
                    {r.accused.branch} • {r.accused.year} • STRIKE {r.accused.badgeStrikes}/2 •{' '}
                    {r.sectorName || 'Unspecified'}
                  </p>
                  {r.note && (
                    <p className="mt-2 border border-hairline bg-obsidian p-2 text-xs text-ink">
                      {r.note}
                    </p>
                  )}
                  {r.hasEvidencePhoto && (
                    <button
                      type="button"
                      onClick={() => setMarshalLightboxReport(r)}
                      className="touch-target mt-2 inline-flex items-center gap-1.5 border border-amber-signal/70 bg-amber-signal/10 px-3 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      View Photo
                    </button>
                  )}

                  {r.status === 'OPEN' && r.accused.badgeStrikes === 0 ? (
                    <button
                      type="button"
                      disabled={complianceBusyId === r.id}
                      onClick={() => void handleMarshalWarnReport(r.id)}
                      className="touch-target mt-3 w-full bg-amber-signal py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider text-obsidian disabled:opacity-40"
                    >
                      {complianceBusyId === r.id ? 'Sending...' : 'Issue Strike 1 Warning'}
                    </button>
                  ) : (
                    <p className="mt-3 border-t border-hairline pt-2 font-mono text-[10px] uppercase text-crimson-bright">
                      Escalate to Admin (/admin) for Strike 2 / Removal
                    </p>
                  )}
                </div>
              ))}
              {complianceReports.length === 0 && (
                <p className="py-8 text-center text-xs text-muted">
                  No open or warned compliance reports right now.
                </p>
              )}
            </div>
          </div>
        )}

        {/* TAB: RESTRICTED (RED ZONE LOCKS) */}
        {tab === 'RESTRICTED' && (
          <div className="flex flex-col gap-3">
            {restrictedList.map((r) => (
              <div key={r.playerId} className="border border-crimson/60 bg-graphite p-4">
                <div className="flex items-center justify-between font-mono text-[10px] uppercase">
                  <span className="font-bold text-crimson-bright">
                    {r.restriction?.zoneName || 'Red Zone'}
                  </span>
                  <span className="tabular text-muted">
                    {r.lastLocation ? `±${r.lastLocation.accuracyMeters}m` : 'No fix'}
                  </span>
                </div>
                <p className="mt-1 text-sm font-bold text-ink">
                  {r.publicCode} — {r.displayName}
                </p>
                <p className="font-mono text-[10px] text-titanium">
                  {r.branch} • {r.year} • Lock #{r.restrictionCount}
                </p>
                {r.restriction?.appealNote && (
                  <p className="mt-2 border border-amber-signal/50 bg-amber-signal/10 p-2 text-xs text-ink">
                    Appeal: {r.restriction.appealNote}
                  </p>
                )}
                <button
                  type="button"
                  disabled={releaseBusyId === r.playerId}
                  onClick={() => void handleReleaseRestricted(r.playerId)}
                  className="touch-target mt-3 w-full bg-emerald-signal py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider text-obsidian disabled:opacity-40"
                >
                  {releaseBusyId === r.playerId ? 'Releasing...' : 'Verify Safe & Release'}
                </button>
              </div>
            ))}
            {restrictedList.length === 0 && (
              <p className="py-10 text-center text-xs text-muted">
                No players are currently restricted by Red Zones.
              </p>
            )}
          </div>
        )}

        {/* TAB 4: DISPUTES & INCIDENT LOG */}
        {tab === 'DISPUTES' && (
          <div className="flex flex-col gap-3">
            {disputes.map((d) => (
              <div key={d.disputeId} className="border border-hairline bg-graphite p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright">
                    <Flag className="h-3 w-3" />
                    {d.reason.replace('_', ' ')}
                  </span>
                  <span
                    className={cn(
                      'font-mono text-[10px] uppercase tracking-wider',
                      d.status === 'OPEN'
                        ? 'text-crimson-bright'
                        : 'text-emerald-bright'
                    )}
                  >
                    {d.status}
                  </span>
                </div>
                <p className="mt-2 text-xs text-ink">{d.note}</p>
                <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-muted">
                  <span>Reporter: {d.reporterName}</span>
                  <span className="tabular">{formatTimeIST(d.createdAtMs)}</span>
                </div>
                <p className="mt-2 border-t border-hairline pt-2 font-mono text-[10px] uppercase text-titanium">
                  Escalate to Coordinator Control Tower (/admin) to revert tag if valid.
                </p>
              </div>
            ))}
            {disputes.length === 0 && (
              <p className="py-10 text-center text-xs text-muted">
                No disputes filed yet.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Quick QR Lookup Scanner */}
      {scannerOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-obsidian p-4">
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4">
            <div className="flex items-center justify-between border-b border-hairline pb-3">
              <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                Scan Badge QR
              </span>
              <button
                type="button"
                onClick={() => setScannerOpen(false)}
                className="touch-target border border-hairline bg-graphite px-2.5 text-titanium"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <QrScannerView
              active={scannerOpen}
              onScan={(txt) => {
                setScannerOpen(false);
                setQuery(txt);
                void fetchLookup(txt);
              }}
              helperText="Scan any player's Claim QR or Tag QR to look up status"
            />
          </div>
        </div>
      )}
      <EvidenceLightboxModal
        report={marshalLightboxReport}
        mode="MARSHAL"
        onClose={() => setMarshalLightboxReport(null)}
      />
    </main>
  );
}
