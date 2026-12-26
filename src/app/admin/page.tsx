'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  Flag,
  GitBranch,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Map as MapIcon,
  Megaphone,
  Mic,
  Pause,
  Play,
  Printer,
  Radar,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import { PhaseBadge } from '@/components/PhaseBadge';
import { LoopGraphAdmin } from '@/components/LoopGraphAdmin';
import { ComplianceQueueAdmin } from '@/components/ComplianceQueueAdmin';
import { AnomalyQueueAdmin } from '@/components/AnomalyQueueAdmin';
import { PrintableBadges } from '@/components/PrintableBadges';
import { PrintableCheckpoints } from '@/components/PrintableCheckpoints';
import { PrintableRulesPoster } from '@/components/PrintableRulesPoster';
import { LiveRadarAdmin } from '@/components/admin/LiveRadarAdmin';
import { ZonesGpsAdmin } from '@/components/admin/ZonesGpsAdmin';
import { AwardsAdminPanel } from '@/components/admin/AwardsAdminPanel';
import { ReplayStudioAdmin } from '@/components/admin/ReplayStudioAdmin';
import { CasterConfigPanel } from '@/components/admin/CasterConfigPanel';
import { PassesAdminPanel } from '@/components/admin/PassesAdminPanel';
import { IntermissionControlCard } from '@/components/admin/IntermissionControlCard';
import { PhotoReviewDashboard } from '@/components/admin/PhotoReviewDashboard';
import { useAuthUser } from '@/hooks/useRealtimeGame';
import { useServerClock } from '@/hooks/useServerClock';
import { apiFetch, getIdTokenOrNull, type ApiFetchError } from '@/lib/api-client';
import { generateSyntheticDemoEvidence } from '@/lib/evidence-image';
import { getClientAuth } from '@/lib/firebase-client';
import { cn, formatCountdown, formatTimeIST } from '@/lib/cn';
import type {
  AdminLoopNode,
  AdminPlayerRow,
  AnnouncementLevel,
  AttributionMode,
  AuditLogDoc,
  CheckpointDoc,
  DisputeDoc,
  GameStatePublic,
  PrintableBadgeRecord,
  SectorDoc,
  SectorStatus,
  WaveDoc,
} from '@/types/game';

type AdminTab =
  | 'OVERVIEW'
  | 'RADAR'
  | 'ZONES'
  | 'LOOP'
  | 'PLAYERS'
  | 'WAVES'
  | 'COMPLIANCE'
  | 'ANOMALIES'
  | 'DISPUTES'
  | 'AWARDS'
  | 'REPLAY'
  | 'PHOTO_REVIEW'
  | 'PASSES'
  | 'PRINT'
  | 'DEMO';

interface AdminOverviewResponse {
  ok: true;
  gameState: GameStatePublic;
  sectors: SectorDoc[];
  players: AdminPlayerRow[];
  loopNodes: AdminLoopNode[];
  disputes: DisputeDoc[];
  openComplianceCount?: number;
  openAnomaliesCount?: number;
  waves: WaveDoc[];
  checkpoints: CheckpointDoc[];
  auditLogs: AuditLogDoc[];
}

interface ExportCheckpoint extends CheckpointDoc {
  qrPayload: string;
}

export default function AdminPage() {
  const { user, loading: authLoading } = useAuthUser();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  const [tab, setTab] = useState<AdminTab>('OVERVIEW');
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [openComplianceCount, setOpenComplianceCount] = useState(0);
  const [openAnomaliesCount, setOpenAnomaliesCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  // Controls state
  const [headStartMins, setHeadStartMins] = useState(10);
  const [timerMins, setTimerMins] = useState(180);
  const [announceText, setAnnounceText] = useState('');
  const [announceLevel, setAnnounceLevel] = useState<AnnouncementLevel>('INFO');
  const [waveDuration, setWaveDuration] = useState(12);
  const [wavePreRollSec, setWavePreRollSec] = useState(3);
  const [waveRequirePin, setWaveRequirePin] = useState(false);
  const [waveRotationSec, setWaveRotationSec] = useState(300);
  const [safeZonesDraft, setSafeZonesDraft] = useState('');
  const [sectorsDraft, setSectorsDraft] = useState<SectorDoc[]>([]);

  // Players tab state
  const [playerSearch, setPlayerSearch] = useState('');
  const [csvText, setCsvText] = useState('');
  const [autoCheckInImport, setAutoCheckInImport] = useState(true);
  const [lateName, setLateName] = useState('');
  const [lateBranch, setLateBranch] = useState('CSE');
  const [lateYear, setLateYear] = useState('2nd');
  const [lateRoll, setLateRoll] = useState('');

  // Print Studio state
  const [printMode, setPrintMode] = useState<'BADGES' | 'POSTERS' | 'RULES'>('BADGES');
  const [badgesData, setBadgesData] = useState<PrintableBadgeRecord[]>([]);
  const [singleReprintId, setSingleReprintId] = useState<string | null>(null);
  const [postersData, setPostersData] = useState<ExportCheckpoint[]>([]);
  const [printLoaded, setPrintLoaded] = useState(false);

  // Audit filter
  const [auditSearch, setAuditSearch] = useState('');

  const { nowMs } = useServerClock(data?.gameState.serverTimeMs);

  const showToast = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 4500);
  };

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setAuthError(null);
    try {
      const res = await apiFetch<AdminOverviewResponse>('/api/admin/overview', {
        requireAuth: true,
      });
      setData(res);
      setOpenComplianceCount(res.openComplianceCount ?? 0);
      setOpenAnomaliesCount(res.openAnomaliesCount ?? 0);
      setSectorsDraft(res.sectors);
      setSafeZonesDraft(res.gameState.safeZones.join('\n'));
    } catch (err) {
      const e = err as ApiFetchError;
      if (e.status === 401 || e.status === 403) {
        setAuthError(e.message);
      } else {
        showToast(e.message || 'Failed to load control tower.', 'err');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user && !user.isAnonymous) {
      void fetchOverview();
    }
  }, [user, fetchOverview]);

  const loadPrintAssets = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: true;
        badges: PrintableBadgeRecord[];
        checkpoints: ExportCheckpoint[];
      }>('/api/admin/badges/export', { requireAuth: true });
      setBadgesData(res.badges);
      setPostersData(res.checkpoints);
      setPrintLoaded(true);
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || 'Could not export printable QR assets.', 'err');
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const auth = getClientAuth();
    if (!auth) {
      setLoginError('Firebase client configuration missing.');
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch {
      setLoginError('Invalid coordinator email or password.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSignOut = async () => {
    const auth = getClientAuth();
    if (auth) await signOut(auth);
    setData(null);
  };

  const runAction = async (
    label: string,
    fn: () => Promise<{ message?: string } | void>,
    confirmText?: string
  ) => {
    if (confirmText && typeof window !== 'undefined' && !window.confirm(confirmText)) {
      return;
    }
    setBusy(true);
    try {
      const res = await fn();
      showToast((res && res.message) || `${label} complete.`);
      await fetchOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      showToast(e.message || `${label} failed.`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleBuildLoop = () =>
    void runAction(
      'Build Closed Loop',
      () =>
        apiFetch('/api/admin/game/build-loop', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ headStartMinutes: headStartMins, includeRegistered: true }),
        }),
      `Generate a fresh closed Hamiltonian loop with a ${headStartMins}-minute head start? This resets tagsCount to 0 for eligible players.`
    );

  const handlePhase = (action: string, durationMinutes?: number, confirmText?: string) =>
    void runAction(
      `Phase ${action}`,
      () =>
        apiFetch('/api/admin/game/phase', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ action, durationMinutes }),
        }),
      confirmText
    );

  const handleImportCsv = async () => {
    const rows = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rows.length === 0) {
      showToast('Paste at least one player line: Name, Branch, Year, Roll(optional)', 'err');
      return;
    }

    const parsedPlayers = rows
      .filter((line, idx) => !(idx === 0 && /^name\s*,/i.test(line)))
      .map((line) => {
        const cols = line.split(',').map((c) => c.trim());
        return {
          displayName: cols[0] || '',
          branch: cols[1] || 'CSE',
          year: cols[2] || '1st',
          rollOrRegNo: cols[3] || '',
        };
      })
      .filter((p) => p.displayName.length >= 2);

    if (parsedPlayers.length === 0) {
      showToast('No valid player names found in pasted CSV.', 'err');
      return;
    }

    await runAction('CSV Import', async () => {
      const res = await apiFetch<{ importedCount: number }>('/api/admin/players/import', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          players: parsedPlayers,
          autoCheckIn: autoCheckInImport,
        }),
      });
      setCsvText('');
      return { message: `Imported ${res.importedCount} player(s) with unique QR & backup codes.` };
    });
  };

  const handleLateJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    await runAction('Late Joiner Splice', async () => {
      const res = await apiFetch<{ message: string }>('/api/admin/players/late-join', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          displayName: lateName,
          branch: lateBranch,
          year: lateYear,
          rollOrRegNo: lateRoll,
          spliceIntoLoop: true,
        }),
      });
      setLateName('');
      setLateRoll('');
      return { message: res.message };
    });
  };

  const handleDisqualify = (playerId: string, displayName: string) =>
    void runAction(
      'Disqualify',
      () =>
        apiFetch(`/api/admin/players/${playerId}/dq`, {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ reason: 'Coordinator removal' }),
        }),
      `Disqualify ${displayName} and bridge the loop cleanly (0 tag points awarded)?`
    );

  const handleResetDevice = (playerId: string, displayName: string) =>
    void runAction('Reset Device', () =>
      apiFetch('/api/marshal/reset-device', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ playerId }),
      })
    );

  const handleResolveDispute = async (
    disputeId: string,
    decision: 'UPHELD_REVERT' | 'DISMISSED',
    forceOverride = false
  ) => {
    try {
      setBusy(true);
      const res = await apiFetch<{ message: string }>(
        `/api/admin/disputes/${disputeId}/resolve`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ decision, forceOverride }),
        }
      );
      showToast(res.message);
      await fetchOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      if (e.conflict && decision === 'UPHELD_REVERT' && !forceOverride) {
        if (window.confirm(`${e.message}\n\nProceed with forced splice override?`)) {
          setBusy(false);
          await handleResolveDispute(disputeId, decision, true);
          return;
        }
      } else {
        showToast(e.message || 'Dispute resolution failed.', 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadAuditCsv = async () => {
    const token = await getIdTokenOrNull();
    if (!token) return;
    const res = await fetch('/api/admin/audit/export', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      showToast('Failed to export audit CSV.', 'err');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `blackout-audit-pravah2027.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredPlayers = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    const list = data?.players ?? [];
    if (!q) return list;
    return list.filter(
      (p) =>
        p.displayName.toLowerCase().includes(q) ||
        p.joinCode.toLowerCase().includes(q) ||
        p.branch.toLowerCase().includes(q) ||
        String(p.badgeNumber) === q
    );
  }, [data?.players, playerSearch]);

  const filteredLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    const list = data?.auditLogs ?? [];
    if (!q) return list;
    return list.filter(
      (l) =>
        l.action.toLowerCase().includes(q) ||
        l.actorLabel.toLowerCase().includes(q) ||
        JSON.stringify(l.metadata).toLowerCase().includes(q)
    );
  }, [data?.auditLogs, auditSearch]);

  if (authLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian text-titanium">
        <Loader2 className="h-6 w-6 animate-spin" />
      </main>
    );
  }

  if (!user || user.isAnonymous) {
    return (
      <main className="bg-tactical-grid flex min-h-screen items-center justify-center bg-obsidian px-4">
        <div className="w-full max-w-sm border border-hairline bg-graphite p-6">
          <div className="flex items-center gap-2 text-ink">
            <Lock className="h-4 w-4 text-crimson-bright" />
            <span className="font-mono text-xs font-semibold uppercase tracking-[0.2em]">
              Coordinator Control Tower
            </span>
          </div>
          <p className="mt-2 text-xs text-muted">
            Sign in with an authorized Firebase Admin email listed in <code className="text-titanium">ADMIN_ALLOWED_EMAILS</code>.
          </p>

          {loginError && (
            <div className="mt-4 border border-crimson/60 bg-crimson/10 p-3 text-xs text-crimson-bright">
              {loginError}
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-5 flex flex-col gap-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="coordinator@skit.ac.in"
              className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink outline-none focus:border-crimson"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink outline-none focus:border-crimson"
            />
            <button
              type="submit"
              disabled={loginBusy}
              className="touch-target bg-crimson py-3 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-ink hover:bg-crimson-bright disabled:opacity-40"
            >
              {loginBusy ? 'Authenticating...' : 'Sign In to /admin'}
            </button>
          </form>

          <Link
            href="/"
            className="mt-4 block text-center font-mono text-[10px] uppercase tracking-wider text-muted hover:text-ink"
          >
            ← Back to Entry Gate
          </Link>
        </div>
      </main>
    );
  }

  const gs = data?.gameState;
  const openDisputesCount =
    data?.disputes.filter((d) => d.status === 'OPEN').length ?? 0;

  return (
    <main className="min-h-screen bg-obsidian text-ink">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-hairline bg-graphite px-5 py-3">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="font-mono text-sm font-bold uppercase tracking-[0.2em] text-ink">
                BLACKOUT // CONTROL TOWER
              </h1>
              <p className="font-mono text-[10px] text-muted">{user.email}</p>
            </div>
            {gs && (
              <PhaseBadge
                phase={gs.phase}
                waveActive={gs.activeWave?.status === 'ACTIVE'}
              />
            )}
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/admin/cast"
              target="_blank"
              className="inline-flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-amber-bright hover:border-amber-signal"
            >
              <Mic className="h-3 w-3" />
              Caster View
            </Link>
            <Link
              href="/display"
              target="_blank"
              className="inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-ink hover:border-ink"
            >
              <ExternalLink className="h-3 w-3" />
              /display
            </Link>
            <button
              type="button"
              onClick={() => void fetchOverview()}
              className="inline-flex items-center gap-1.5 border border-hairline bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
            >
              <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 border border-hairline bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
            >
              <LogOut className="h-3 w-3" />
              Out
            </button>
          </div>
        </div>
      </header>

      {/* Single-Line Tab Bar */}
      <nav className="no-print border-b border-hairline bg-obsidian px-5">
        <div className="mx-auto flex max-w-7xl items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'OVERVIEW', label: 'Overview', icon: Activity },
              { id: 'RADAR', label: 'Live Radar', icon: Radar },
              { id: 'ZONES', label: 'Zones & GPS', icon: MapIcon },
              { id: 'LOOP', label: 'Loop Graph', icon: GitBranch },
              { id: 'PLAYERS', label: `Players (${data?.players.length ?? 0})`, icon: Users },
              { id: 'WAVES', label: 'Waves & Sectors', icon: Layers },
              {
                id: 'COMPLIANCE',
                label: `Compliance${openComplianceCount > 0 ? ` (${openComplianceCount})` : ''}`,
                icon: ShieldAlert,
              },
              {
                id: 'ANOMALIES',
                label: `Anomalies${openAnomaliesCount > 0 ? ` (${openAnomaliesCount})` : ''}`,
                icon: AlertTriangle,
              },
              { id: 'DISPUTES', label: `Disputes (${openDisputesCount})`, icon: Flag },
              { id: 'AWARDS', label: 'Awards', icon: Award },
              { id: 'REPLAY', label: 'Replay Studio', icon: Film },
              { id: 'PHOTO_REVIEW', label: 'Photo Review', icon: ShieldAlert },
              { id: 'PASSES', label: 'Passes & Rations', icon: Layers },
              { id: 'PRINT', label: 'Print Studio', icon: Printer },
              { id: 'DEMO', label: 'Demo Mode', icon: Sparkles },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                if (id === 'PRINT' && !printLoaded) void loadPrintAssets();
              }}
              className={cn(
                'flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] transition',
                tab === id
                  ? 'border-crimson bg-graphite text-ink'
                  : 'border-transparent text-muted hover:text-titanium'
              )}
            >
              <Icon
                className={cn(
                  'h-3.5 w-3.5',
                  id === 'COMPLIANCE' && openComplianceCount > 0 && 'animate-pulse text-crimson-bright'
                )}
              />
              {label}
            </button>
          ))}
        </div>
      </nav>

      {/* Auth Error */}
      {authError && (
        <div className="mx-auto mt-6 max-w-3xl border border-crimson bg-crimson/10 p-5 text-sm text-crimson-bright">
          <AlertTriangle className="mr-2 inline h-4 w-4" />
          {authError}
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={cn(
            'no-print fixed bottom-5 right-5 z-50 max-w-md border px-4 py-3 text-xs font-medium shadow-none',
            toast.kind === 'ok'
              ? 'border-emerald-signal bg-obsidian text-emerald-bright'
              : 'border-crimson bg-obsidian text-crimson-bright'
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

      {/* Content */}
      <div className="mx-auto max-w-7xl p-5">
        {tab === 'RADAR' && (
          <LiveRadarAdmin
            sectors={data?.sectors ?? []}
            onToast={showToast}
            onRefreshOverview={() => void fetchOverview()}
          />
        )}

        {tab === 'AWARDS' && (
          <AwardsAdminPanel
            gameState={data?.gameState}
            players={data?.players ?? []}
            onToast={showToast}
            onRefreshOverview={() => void fetchOverview()}
          />
        )}

        {tab === 'REPLAY' && (
          <ReplayStudioAdmin
            gameState={data?.gameState}
            onToast={showToast}
            onRefreshOverview={() => void fetchOverview()}
          />
        )}

        {tab === 'PASSES' && <PassesAdminPanel onToast={showToast} />}

        {tab === 'PHOTO_REVIEW' && (
          <PhotoReviewDashboard requireAdminAuth onToast={showToast} />
        )}

        {tab === 'ZONES' && (
          <ZonesGpsAdmin sectors={data?.sectors ?? []} onToast={showToast} />
        )}

        {/* ================= TAB 1: OVERVIEW & PHASE CONTROL ================= */}
        {tab === 'OVERVIEW' && gs && (
          <div className="flex flex-col gap-5">
            {!gs.campusNatRelaxedIpLimits && (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-amber-signal bg-amber-signal/10 px-4 py-3 text-xs text-amber-bright">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    <strong className="font-mono uppercase tracking-wider">Campus NAT Strict:</strong>{' '}
                    Shared SKIT Wi-Fi IPs may hit claim/tag rate limits during peak check-in. Enable Relaxed NAT mode in Anomalies or set <code className="font-mono">CAMPUS_NAT_RELAXED_IP_LIMITS=&quot;true&quot;</code>.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('ANOMALIES')}
                  className="shrink-0 border border-amber-signal px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-amber-bright hover:bg-amber-signal/20"
                >
                  Open Toggle
                </button>
              </div>
            )}

            {/* KPI Metrics Row */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              {[
                { label: 'REGISTERED', val: gs.totalRegistered, tone: 'text-ink' },
                { label: 'CHECKED IN', val: gs.totalCheckedIn, tone: 'text-amber-bright' },
                { label: 'ALIVE', val: gs.aliveCount, tone: 'text-emerald-bright' },
                { label: 'ELIMINATED', val: gs.totalEliminations, tone: 'text-crimson-bright' },
                { label: 'OPEN DISPUTES', val: openDisputesCount, tone: openDisputesCount > 0 ? 'text-amber-bright' : 'text-titanium' },
              ].map((m) => (
                <div key={m.label} className="border border-hairline bg-graphite p-4">
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                    {m.label}
                  </p>
                  <p className={cn('tabular mt-2 font-mono text-3xl font-bold', m.tone)}>
                    {m.val}
                  </p>
                </div>
              ))}
            </div>

            <CasterConfigPanel
              config={gs.casterConfig}
              onToast={showToast}
              onSaved={() => void fetchOverview()}
            />

            <IntermissionControlCard
              gameState={gs}
              onToast={showToast}
              onRefresh={() => void fetchOverview()}
              onOpenPassesTab={() => setTab('PASSES')}
            />

            <div className="grid gap-5 lg:grid-cols-2">
              {/* Phase State Machine */}
              <section className="border border-hairline bg-graphite p-5">
                <div className="flex items-center justify-between border-b border-hairline pb-3">
                  <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                    Phase State Machine
                  </h2>
                  <span className="tabular font-mono text-xs text-titanium">
                    {gs.phaseEndsAtMs
                      ? formatCountdown(Math.max(0, gs.phaseEndsAtMs - nowMs))
                      : 'NO TIMER'}
                  </span>
                </div>

                <div className="mt-4 flex items-center gap-3">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    Head Start (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={headStartMins}
                    onChange={(e) => setHeadStartMins(Number(e.target.value))}
                    className="w-20 border border-hairline-active bg-obsidian px-2 py-1 font-mono text-xs text-ink"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleBuildLoop}
                    className="ml-auto bg-crimson px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink hover:bg-crimson-bright disabled:opacity-40"
                  >
                    Build Closed Loop
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePhase('HEAD_START', headStartMins)}
                    className="border border-hairline-active bg-carbon py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider hover:border-ink"
                  >
                    Start Head Start
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePhase('OPEN_HUNT', 180)}
                    className="border border-emerald-signal/60 bg-emerald-signal/10 py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-bright hover:bg-emerald-signal/20"
                  >
                    Go Live (Hunt)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePhase('SHRINKING_ZONE', 45)}
                    className="border border-amber-signal/60 bg-amber-signal/10 py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright"
                  >
                    Shrink Phase
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      handlePhase('FINALE_1V1', 20, 'Force transition to FINAL 1v1 SHOWDOWN?')
                    }
                    className="border border-crimson/60 bg-crimson/10 py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-crimson-bright"
                  >
                    Force 1v1 Finale
                  </button>
                  {gs.phase === 'PAUSED' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handlePhase('RESUME')}
                      className="flex items-center justify-center gap-1.5 bg-emerald-signal py-2.5 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
                    >
                      <Play className="h-3 w-3" />
                      Resume
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handlePhase('PAUSE')}
                      className="flex items-center justify-center gap-1.5 border border-amber-signal bg-amber-signal/20 py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright"
                    >
                      <Pause className="h-3 w-3" />
                      Emergency Pause
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      handlePhase('END', undefined, 'Conclude round and crown Champion now?')
                    }
                    className="border border-hairline-active bg-obsidian py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-titanium hover:border-crimson hover:text-crimson-bright"
                  >
                    End Game
                  </button>
                </div>

                {/* Editable countdown */}
                <div className="mt-4 flex items-center gap-2 border-t border-hairline pt-4">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    Set Timer (min):
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={480}
                    value={timerMins}
                    onChange={(e) => setTimerMins(Number(e.target.value))}
                    className="w-20 border border-hairline-active bg-obsidian px-2 py-1 font-mono text-xs text-ink"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePhase('UPDATE_TIMER', timerMins)}
                    className="border border-hairline-active bg-carbon px-3 py-1 font-mono text-[10px] uppercase tracking-wider hover:border-ink"
                  >
                    Update Clock
                  </button>
                </div>
              </section>

              {/* Announcement Broadcaster & Privacy Controls */}
              <section className="flex flex-col gap-5 border border-hairline bg-graphite p-5">
                <div>
                  <h2 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                    <Megaphone className="h-3.5 w-3.5 text-amber-bright" />
                    Live Announcement Banner
                  </h2>
                  <div className="mt-3 flex gap-2">
                    <select
                      value={announceLevel}
                      onChange={(e) => setAnnounceLevel(e.target.value as AnnouncementLevel)}
                      className="border border-hairline-active bg-obsidian px-2 font-mono text-xs text-ink"
                    >
                      <option value="INFO">INFO</option>
                      <option value="WARNING">WARNING</option>
                      <option value="CRITICAL">CRITICAL</option>
                    </select>
                    <input
                      type="text"
                      value={announceText}
                      onChange={(e) => setAnnounceText(e.target.value)}
                      placeholder="Message pushed to /play & /display..."
                      className="flex-1 border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink outline-none focus:border-ink"
                    />
                  </div>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={busy || !announceText.trim()}
                      onClick={() =>
                        void runAction('Broadcast', async () => {
                          await apiFetch('/api/admin/announcements', {
                            method: 'POST',
                            requireAuth: true,
                            body: JSON.stringify({ text: announceText, level: announceLevel }),
                          });
                          setAnnounceText('');
                          return { message: 'Announcement live on /play and /display.' };
                        })
                      }
                      className="bg-ink px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-obsidian disabled:opacity-40"
                    >
                      Broadcast Now
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction('Clear Banner', () =>
                          apiFetch('/api/admin/announcements', {
                            method: 'POST',
                            requireAuth: true,
                            body: JSON.stringify({ text: '', clear: true }),
                          })
                        )
                      }
                      className="border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-titanium"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Anti-Leak Privacy Settings */}
                <div className="border-t border-hairline pt-4">
                  <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                    Anti-Leak & Attribution Controls
                  </h2>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {(['ANONYMIZED', 'DELAYED', 'FULL'] as AttributionMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(`Attribution → ${m}`, () =>
                            apiFetch('/api/admin/settings', {
                              method: 'POST',
                              requireAuth: true,
                              body: JSON.stringify({ attributionMode: m }),
                            })
                          )
                        }
                        className={cn(
                          'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
                          gs.attributionMode === m
                            ? 'border-crimson bg-crimson/20 text-ink'
                            : 'border-hairline bg-obsidian text-muted hover:text-ink'
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction('Leaderboard Names', () =>
                          apiFetch('/api/admin/settings', {
                            method: 'POST',
                            requireAuth: true,
                            body: JSON.stringify({
                              showLeaderboardNames: !gs.showLeaderboardNames,
                            }),
                          })
                        )
                      }
                      className="border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-ink"
                    >
                      Leaderboard: {gs.showLeaderboardNames ? 'REAL NAMES' : 'CODED UNITS'}
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          'Post-Game Reveal',
                          () =>
                            apiFetch('/api/admin/settings', {
                              method: 'POST',
                              requireAuth: true,
                              body: JSON.stringify({
                                postGameRevealUnlocked: !gs.postGameRevealUnlocked,
                              }),
                            }),
                          gs.postGameRevealUnlocked
                            ? 'Re-hide full attribution lineage?'
                            : 'Unlock full post-game attribution graph & lineage to all players?'
                        )
                      }
                      className={cn(
                        'border px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider',
                        gs.postGameRevealUnlocked
                          ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                          : 'border-hairline-active bg-carbon text-titanium'
                      )}
                    >
                      Post-Game Reveal: {gs.postGameRevealUnlocked ? 'UNLOCKED' : 'LOCKED'}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* ================= TAB 2: SECRET LOOP GRAPH ================= */}
        {tab === 'LOOP' && data && (
          <LoopGraphAdmin
            nodes={data.loopNodes}
            sectors={data.sectors}
            onDisqualify={handleDisqualify}
          />
        )}

        {/* ================= TAB 3: PLAYERS & WALK-INS ================= */}
        {tab === 'PLAYERS' && data && (
          <div className="flex flex-col gap-5">
            <div className="grid gap-5 lg:grid-cols-2">
              {/* Bulk CSV Import */}
              <section className="border border-hairline bg-graphite p-5">
                <h2 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                  <Upload className="h-3.5 w-3.5" />
                  Bulk CSV Import
                </h2>
                <p className="mt-1 text-xs text-muted">
                  One student per line: <code className="text-titanium">Name, Branch, Year, RollNo(optional)</code>
                </p>
                <textarea
                  rows={4}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={`Aarav Sharma, CSE, 3rd, 23ESKCS001\nPriya Rathore, IT, 2nd, 24ESKIT012`}
                  className="mt-3 w-full border border-hairline-active bg-obsidian p-3 font-mono text-xs text-ink outline-none focus:border-ink"
                />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-titanium">
                    <input
                      type="checkbox"
                      checked={autoCheckInImport}
                      onChange={(e) => setAutoCheckInImport(e.target.checked)}
                    />
                    Auto mark CHECKED_IN
                  </label>
                  <button
                    type="button"
                    disabled={busy || !csvText.trim()}
                    onClick={() => void handleImportCsv()}
                    className="bg-ink px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-obsidian disabled:opacity-40"
                  >
                    Import Roster
                  </button>
                </div>
              </section>

              {/* Late Walk-In Splice */}
              <form
                onSubmit={handleLateJoin}
                className="border border-hairline bg-graphite p-5"
              >
                <h2 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                  <UserPlus className="h-3.5 w-3.5 text-emerald-bright" />
                  Late Walk-In & Live Edge Splice
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Adds a walk-in and splices <code className="text-titanium">U → New → V</code> seamlessly into the active cycle.
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  <input
                    required
                    value={lateName}
                    onChange={(e) => setLateName(e.target.value)}
                    placeholder="Full Name"
                    className="col-span-2 border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink"
                  />
                  <input
                    value={lateBranch}
                    onChange={(e) => setLateBranch(e.target.value)}
                    placeholder="Branch (e.g. CSE)"
                    className="border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink"
                  />
                  <input
                    value={lateYear}
                    onChange={(e) => setLateYear(e.target.value)}
                    placeholder="Year (e.g. 2nd)"
                    className="border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink"
                  />
                  <input
                    value={lateRoll}
                    onChange={(e) => setLateRoll(e.target.value)}
                    placeholder="Roll No (optional)"
                    className="col-span-2 border border-hairline-active bg-obsidian px-3 py-2 text-xs text-ink"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !lateName.trim()}
                  className="mt-3 w-full bg-emerald-signal py-2.5 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian disabled:opacity-40"
                >
                  Add & Splice Into Live Loop
                </button>
              </form>
            </div>

            {/* Searchable Players Table */}
            <section className="border border-hairline bg-graphite">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline p-4">
                <div className="relative w-full max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <input
                    type="text"
                    value={playerSearch}
                    onChange={(e) => setPlayerSearch(e.target.value)}
                    placeholder="Search name, code, branch..."
                    className="w-full border border-hairline-active bg-obsidian py-1.5 pl-8 pr-3 text-xs text-ink"
                  />
                </div>
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  Showing {filteredPlayers.length} / {data.players.length}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-hairline bg-obsidian font-mono text-[10px] uppercase tracking-wider text-muted">
                    <tr>
                      <th className="px-4 py-2.5">#</th>
                      <th className="px-4 py-2.5">Name</th>
                      <th className="px-4 py-2.5">Branch/Yr</th>
                      <th className="px-4 py-2.5">Join Code</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Tags</th>
                      <th className="px-4 py-2.5">Strike</th>
                      <th className="px-4 py-2.5">Device</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {filteredPlayers.map((p) => (
                      <tr key={p.playerId} className="hover:bg-carbon/60">
                        <td className="tabular px-4 py-2.5 font-mono text-muted">
                          {p.publicCode || `BLK-${String(p.badgeNumber).padStart(3, '0')}`}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-ink">
                          {p.displayName}
                          {p.isDemo && (
                            <span className="ml-2 border border-amber-signal/50 px-1 py-0.5 font-mono text-[8px] uppercase text-amber-bright">
                              DEMO
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-titanium">
                          {p.branch} • {p.year}
                        </td>
                        <td className="tabular px-4 py-2.5 font-mono text-ink">
                          {p.joinCode}
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={cn(
                              'font-mono text-[10px] uppercase',
                              p.status === 'ALIVE'
                                ? 'text-emerald-bright'
                                : p.status === 'ELIMINATED' || p.status === 'DISQUALIFIED'
                                  ? 'text-crimson-bright'
                                  : 'text-amber-bright'
                            )}
                          >
                            {p.status}
                          </span>
                        </td>
                        <td className="tabular px-4 py-2.5 font-mono text-ink">
                          {p.tagsCount}
                        </td>
                        <td className="tabular px-4 py-2.5 font-mono text-[10px]">
                          {(p.badgeStrikes ?? 0) > 0 ? (
                            <span className="border border-amber-signal bg-amber-signal/15 px-1.5 py-0.5 font-bold text-amber-bright">
                              {p.badgeStrikes}/2
                            </span>
                          ) : (
                            <span className="text-muted">0/2</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[10px] text-muted">
                          <div className="flex flex-col gap-0.5">
                            <span>{p.claimed ? 'LINKED' : 'UNCLAIMED'}</span>
                            {p.status === 'ALIVE' && (
                              <span
                                className={cn(
                                  'text-[9px] font-bold uppercase',
                                  p.livenessState === 'GPS_OFF'
                                    ? 'text-amber-bright'
                                    : p.livenessState === 'OFFLINE' || p.livenessState === 'APP_CLOSED'
                                      ? 'text-crimson-bright'
                                      : p.livenessState === 'EXEMPT'
                                        ? 'text-ink'
                                        : 'text-emerald-bright'
                                )}
                              >
                                {p.pendingLivenessReview
                                  ? `REVIEW: ${p.pendingLivenessReason}`
                                  : (p.livenessState ?? 'ONLINE_ACTIVE').replace('_', ' ')}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {p.status === 'ALIVE' && (
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(
                                    'Grant 5m Exempt',
                                    () =>
                                      apiFetch(`/api/admin/players/${p.playerId}/liveness-exempt`, {
                                        method: 'POST',
                                        requireAuth: true,
                                        body: JSON.stringify({ durationMinutes: 5, reason: 'PHONE_SWAP' }),
                                      })
                                  )
                                }
                                className="border border-hairline-active px-2 py-1 font-mono text-[9px] uppercase text-titanium hover:border-ink hover:text-ink"
                              >
                                5m Swap
                              </button>
                            )}
                            {(p.status === 'DISQUALIFIED' || p.status === 'ELIMINATED') &&
                              (p.eliminationMethod === 'GPS_OFF_TIMEOUT' ||
                                p.eliminationMethod === 'OFFLINE_TIMEOUT' ||
                                p.eliminationMethod === 'APP_CLOSED_TIMEOUT') && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void runAction(
                                      'Restore Player',
                                      () =>
                                        apiFetch(`/api/admin/players/${p.playerId}/restore`, {
                                          method: 'POST',
                                          requireAuth: true,
                                          body: JSON.stringify({ note: 'Restored after connection/GPS drop.' }),
                                        }),
                                      `Restore ${p.displayName} into the active loop with 120s grace?`
                                    )
                                  }
                                  className="border border-emerald-signal/60 px-2 py-1 font-mono text-[9px] uppercase text-emerald-bright hover:bg-emerald-signal hover:text-obsidian"
                                >
                                  Restore
                                </button>
                              )}
                            {p.status !== 'DISQUALIFIED' && (
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(
                                    'Warn Player',
                                    () =>
                                      apiFetch(`/api/admin/players/${p.playerId}/warn`, {
                                        method: 'POST',
                                        requireAuth: true,
                                        body: JSON.stringify({ reason: 'BACK_QR_REMOVED' }),
                                      }),
                                    `Send an anonymous Event Control Strike warning to ${p.displayName}?`
                                  )
                                }
                                className="border border-amber-signal/50 px-2 py-1 font-mono text-[9px] uppercase text-amber-bright hover:bg-amber-signal hover:text-obsidian"
                              >
                                <ShieldAlert className="inline h-3 w-3" /> Warn
                              </button>
                            )}
                            {p.claimed && (
                              <button
                                type="button"
                                onClick={() => handleResetDevice(p.playerId, p.displayName)}
                                className="border border-hairline px-2 py-1 font-mono text-[9px] uppercase text-titanium hover:border-ink hover:text-ink"
                              >
                                Reset Phone
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(
                                  'Reissue Badge',
                                  async () => {
                                    const res = await apiFetch<{
                                      badge: PrintableBadgeRecord;
                                      message: string;
                                    }>(`/api/admin/players/${p.playerId}/reissue-badge`, {
                                      method: 'POST',
                                      requireAuth: true,
                                      body: JSON.stringify({ reason: 'LOST' }),
                                    });
                                    setBadgesData((prev) => [
                                      res.badge,
                                      ...prev.filter((b) => b.playerId !== res.badge.playerId),
                                    ]);
                                    setSingleReprintId(res.badge.playerId);
                                    setPrintMode('BADGES');
                                    setTab('PRINT');
                                    return { message: res.message };
                                  },
                                  `Reissue badge for ${p.displayName}? Old QR & backup code will be permanently revoked.`
                                )
                              }
                              className="border border-hairline-active px-2 py-1 font-mono text-[9px] uppercase text-ink hover:border-amber-signal hover:text-amber-bright"
                            >
                              Reissue
                            </button>
                            {p.status !== 'DISQUALIFIED' && (
                              <button
                                type="button"
                                onClick={() => handleDisqualify(p.playerId, p.displayName)}
                                className="border border-crimson/50 px-2 py-1 font-mono text-[9px] uppercase text-crimson-bright hover:bg-crimson hover:text-ink"
                              >
                                <UserX className="inline h-3 w-3" /> DQ
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* ================= TAB 4: WAVES & SECTORS ================= */}
        {tab === 'WAVES' && gs && (
          <div className="flex flex-col gap-5">
            {/* Blackout Wave Launcher */}
            <section className="border border-hairline bg-graphite p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-amber-bright">
                    <Radio className="h-4 w-4" />
                    Blackout Wave Control
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    Forces active operatives to scan an outdoor Checkpoint QR or expose their broad sector to their hunter.
                  </p>
                </div>
                {gs.activeWave?.status === 'ACTIVE' && (
                  <span className="tabular border border-amber-signal bg-amber-signal/20 px-3 py-1 font-mono text-xs font-bold text-amber-bright">
                    WAVE {gs.activeWave.waveNumber} LIVE • {gs.activeWave.checkedInCount}/
                    {gs.activeWave.totalActiveAtStart} IN
                  </span>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  Duration (min):
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={waveDuration}
                  onChange={(e) => setWaveDuration(Number(e.target.value))}
                  className="w-20 border border-hairline-active bg-obsidian px-2 py-1.5 font-mono text-xs text-ink"
                />
                <label className="flex items-center gap-2 text-xs text-titanium">
                  <input
                    type="checkbox"
                    checked={waveRequirePin}
                    onChange={(e) => setWaveRequirePin(e.target.checked)}
                  />
                  PIN_REQUIRED (uncheck = STATIC_QR_ONLY, lower anti-share protection)
                </label>
                <label className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-muted">
                  Rotate (s):
                  <input
                    type="number"
                    min={0}
                    max={900}
                    value={waveRotationSec}
                    onChange={(e) => setWaveRotationSec(Number(e.target.value))}
                    className="w-16 border border-hairline-active bg-obsidian px-2 py-1 text-xs text-ink"
                  />
                </label>

                <label className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-muted">
                  Pre-Roll Sync:
                  <select
                    value={wavePreRollSec}
                    onChange={(e) => setWavePreRollSec(Number(e.target.value))}
                    className="border border-hairline-active bg-obsidian px-2 py-1 font-mono text-xs text-ink"
                  >
                    {[0, 2, 3, 5].map((s) => (
                      <option key={s} value={s}>
                        {s}s{s === 3 ? ' (Default)' : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="ml-auto flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || gs.activeWave?.status === 'ACTIVE'}
                    onClick={() =>
                      void runAction('Trigger Wave', () =>
                        apiFetch('/api/admin/waves/trigger', {
                          method: 'POST',
                          requireAuth: true,
                          body: JSON.stringify({
                            durationMinutes: waveDuration,
                            preRollSeconds: wavePreRollSec,
                            requireRotatingCode: waveRequirePin,
                            verificationMode: waveRequirePin ? 'PIN_REQUIRED' : 'STATIC_QR_ONLY',
                            pinRotationSeconds: waveRequirePin ? waveRotationSec : 0,
                          }),
                        })
                      )
                    }
                    className="bg-amber-signal px-4 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-obsidian disabled:opacity-40"
                  >
                    Trigger Blackout Wave
                  </button>
                  <button
                    type="button"
                    disabled={busy || gs.activeWave?.status === 'ACTIVE'}
                    onClick={() =>
                      void runAction('Rapid Pulse', () =>
                        apiFetch('/api/admin/waves/trigger', {
                          method: 'POST',
                          requireAuth: true,
                          body: JSON.stringify({
                            durationMinutes: 3,
                            verificationMode: 'STATIC_QR_ONLY',
                            pinRotationSeconds: 0,
                            isRapidPulse: true,
                            instructions: 'RAPID CONVERGENCE PULSE — 3 minutes to scan an open-hub checkpoint!',
                          }),
                        })
                      )
                    }
                    className="border border-amber-signal bg-amber-signal/15 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright disabled:opacity-40"
                  >
                    Rapid Pulse (3m)
                  </button>
                  <button
                    type="button"
                    disabled={busy || gs.activeWave?.status !== 'ACTIVE'}
                    onClick={() =>
                      void runAction(
                        'Close Wave',
                        () =>
                          apiFetch('/api/admin/waves/close', {
                            method: 'POST',
                            requireAuth: true,
                          }),
                        'Close active wave and dispatch broad sector pings to hunters for anyone who missed check-in?'
                      )
                    }
                    className="border border-crimson bg-crimson/20 px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-crimson-bright disabled:opacity-40"
                  >
                    Close Wave & Expose Campers
                  </button>
                </div>
              </div>
            </section>

            {/* Editable Campus Sectors */}
            <section className="border border-hairline bg-graphite p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
                <div>
                  <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                    Campus Sectors (SKIT Jaipur Editable Presets)
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    Toggle outdoor sectors from ACTIVE → CLOSING_SOON → LOCKED to shrink the finale toward the Central Hub.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction('Save Sectors', () =>
                      apiFetch('/api/admin/sectors/update', {
                        method: 'POST',
                        requireAuth: true,
                        body: JSON.stringify({ sectors: sectorsDraft }),
                      })
                    )
                  }
                  className="bg-ink px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian disabled:opacity-40"
                >
                  Save & Broadcast Sectors
                </button>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {sectorsDraft.map((sector, idx) => (
                  <div
                    key={sector.id}
                    className="flex flex-col gap-2 border border-hairline bg-obsidian p-3.5"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        value={sector.shortCode}
                        maxLength={6}
                        onChange={(e) => {
                          const copy = [...sectorsDraft];
                          copy[idx] = { ...sector, shortCode: e.target.value.toUpperCase() };
                          setSectorsDraft(copy);
                        }}
                        className="w-16 border border-hairline bg-graphite px-2 py-1 font-mono text-[11px] uppercase text-titanium"
                      />
                      <input
                        value={sector.name}
                        onChange={(e) => {
                          const copy = [...sectorsDraft];
                          copy[idx] = { ...sector, name: e.target.value };
                          setSectorsDraft(copy);
                        }}
                        className="flex-1 border border-hairline bg-graphite px-2 py-1 text-xs font-medium text-ink"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(['ACTIVE', 'CLOSING_SOON', 'LOCKED'] as SectorStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            const copy = [...sectorsDraft];
                            copy[idx] = { ...sector, status: st };
                            setSectorsDraft(copy);
                          }}
                          className={cn(
                            'flex-1 border py-1.5 font-mono text-[9px] font-semibold uppercase tracking-wider',
                            sector.status === st
                              ? st === 'ACTIVE'
                                ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                                : st === 'CLOSING_SOON'
                                  ? 'border-amber-signal bg-amber-signal/20 text-amber-bright'
                                  : 'border-crimson bg-crimson/20 text-crimson-bright'
                              : 'border-hairline text-muted'
                          )}
                        >
                          {st.replace('_', ' ')}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Permanent Safe Zones Editor */}
            <section className="border border-hairline bg-graphite p-5">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                Permanent Safe Zones (1 per line)
              </h2>
              <textarea
                rows={5}
                value={safeZonesDraft}
                onChange={(e) => setSafeZonesDraft(e.target.value)}
                className="mt-3 w-full border border-hairline-active bg-obsidian p-3 text-xs text-ink"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Save Safe Zones', () =>
                    apiFetch('/api/admin/settings', {
                      method: 'POST',
                      requireAuth: true,
                      body: JSON.stringify({
                        safeZones: safeZonesDraft
                          .split('\n')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      }),
                    })
                  )
                }
                className="mt-3 border border-emerald-signal/60 bg-emerald-signal/10 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-bright"
              >
                Update Safe Zones
              </button>
            </section>
          </div>
        )}

        {/* ================= TAB 5: BADGE COMPLIANCE QUEUE ================= */}
        {tab === 'COMPLIANCE' && (
          <ComplianceQueueAdmin
            nowMs={nowMs}
            onCountsChange={setOpenComplianceCount}
            onActionDone={(msg, kind) => {
              showToast(msg, kind);
              void fetchOverview();
            }}
          />
        )}

        {/* ================= TAB 5B: ANOMALY ALERTS & HARDENING ================= */}
        {tab === 'ANOMALIES' && (
          <div className="flex flex-col gap-5">
            {data && data.players.some((p) => p.autoDqPending) && (
              <div className="border border-amber-signal bg-amber-signal/10 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="font-mono text-xs font-bold uppercase tracking-wider text-amber-bright">
                    {data.players.filter((p) => p.autoDqPending).length} player(s) missed 2 consecutive waves
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const ids = data.players.filter((p) => p.autoDqPending).map((p) => p.playerId);
                      void runAction(
                        'Bulk DQ Pending',
                        () =>
                          apiFetch('/api/admin/waves/bulk-dq-pending', {
                            method: 'POST',
                            requireAuth: true,
                            body: JSON.stringify({ playerIds: ids }),
                          }),
                        `Disqualify ${ids.length} player(s) who missed consecutive waves and bridge loop (0 tag pts)?`
                      );
                    }}
                    className="bg-crimson px-3.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-ink"
                  >
                    DQ All Pending & Bridge
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {data.players
                    .filter((p) => p.autoDqPending)
                    .map((p) => (
                      <button
                        key={p.playerId}
                        type="button"
                        onClick={() =>
                          void runAction('Grant Exemption', () =>
                            apiFetch('/api/admin/waves/exempt', {
                              method: 'POST',
                              requireAuth: true,
                              body: JSON.stringify({
                                playerId: p.playerId,
                                exemptUntilWaveNumber: (gs?.activeWave?.waveNumber ?? 1) + 1,
                              }),
                            })
                          )
                        }
                        className="border border-emerald-signal/60 bg-obsidian px-2.5 py-1 font-mono text-[10px] text-emerald-bright hover:bg-emerald-signal hover:text-obsidian"
                      >
                        Exempt {p.displayName}
                      </button>
                    ))}
                </div>
              </div>
            )}

            <AnomalyQueueAdmin
              onCountsChange={setOpenAnomaliesCount}
              onActionDone={(msg, kind) => {
                showToast(msg, kind);
                void fetchOverview();
              }}
            />

            {/* Maintenance & Security Toggles */}
            <div className="flex flex-wrap items-center gap-2 border border-hairline bg-graphite p-4">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Purge Rate Limits', () =>
                    apiFetch('/api/admin/rate-limits/purge', {
                      method: 'POST',
                      requireAuth: true,
                    })
                  )
                }
                className="border border-hairline-active bg-carbon px-3.5 py-2 font-mono text-[10px] uppercase tracking-wider text-ink hover:border-ink"
              >
                Purge Expired Rate-Limit Windows
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Toggle NAT Limits', () =>
                    apiFetch('/api/admin/settings', {
                      method: 'POST',
                      requireAuth: true,
                      body: JSON.stringify({
                        campusNatRelaxedIpLimits: !gs?.campusNatRelaxedIpLimits,
                      }),
                    })
                  )
                }
                className="border border-hairline-active bg-carbon px-3.5 py-2 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
              >
                Campus Wi-Fi NAT Mode: {gs?.campusNatRelaxedIpLimits ? 'RELAXED' : 'STRICT'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Toggle Missed Wave Mode', () =>
                    apiFetch('/api/admin/settings', {
                      method: 'POST',
                      requireAuth: true,
                      body: JSON.stringify({
                        missedWaveActionMode:
                          gs?.missedWaveActionMode === 'AUTO_DQ' ? 'PREVIEW_CONFIRM' : 'AUTO_DQ',
                      }),
                    })
                  )
                }
                className="border border-hairline-active bg-carbon px-3.5 py-2 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
              >
                2-Wave Action: {gs?.missedWaveActionMode ?? 'PREVIEW_CONFIRM'}
              </button>
            </div>
          </div>
        )}

        {/* ================= TAB 6: DISPUTES & AUDIT LOG ================= */}
        {tab === 'DISPUTES' && data && (
          <div className="flex flex-col gap-5">
            <section className="border border-hairline bg-graphite p-5">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                Rule Disputes ({data.disputes.length})
              </h2>
              <div className="mt-4 space-y-3">
                {data.disputes.map((d) => (
                  <div
                    key={d.disputeId}
                    className="flex flex-wrap items-start justify-between gap-4 border border-hairline bg-obsidian p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
                        <span className="text-amber-bright">{d.reason.replace('_', ' ')}</span>
                        <span className="text-muted">•</span>
                        <span className={d.status === 'OPEN' ? 'text-crimson-bright' : 'text-emerald-bright'}>
                          {d.status}
                        </span>
                        <span className="text-muted">• {formatTimeIST(d.createdAtMs)}</span>
                      </div>
                      <p className="mt-1.5 text-sm font-medium text-ink">
                        {d.reporterName} vs. Hunter {d.hunterName}
                      </p>
                      <p className="mt-1 text-xs text-titanium">{d.note}</p>
                    </div>
                    {d.status === 'OPEN' && (
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveDispute(d.disputeId, 'UPHELD_REVERT')}
                          className="border border-emerald-signal bg-emerald-signal/15 px-3 py-2 font-mono text-[10px] font-semibold uppercase text-emerald-bright hover:bg-emerald-signal hover:text-obsidian"
                        >
                          Uphold & Revert Tag
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveDispute(d.disputeId, 'DISMISSED')}
                          className="border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-titanium hover:text-ink"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {data.disputes.length === 0 && (
                  <p className="py-6 text-center text-xs text-muted">
                    No disputes filed.
                  </p>
                )}
              </div>
            </section>

            {/* Immutable Audit Log */}
            <section className="border border-hairline bg-graphite">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline p-4">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                  Immutable Audit Log ({filteredLogs.length})
                </h2>
                <div className="flex items-center gap-2">
                  <input
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Filter action, player..."
                    className="border border-hairline-active bg-obsidian px-3 py-1.5 text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => void handleDownloadAuditCsv()}
                    className="inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-ink hover:border-ink"
                  >
                    <Download className="h-3 w-3" />
                    CSV
                  </button>
                </div>
              </div>
              <div className="max-h-[420px] overflow-y-auto">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="sticky top-0 border-b border-hairline bg-obsidian text-[10px] uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2">Time</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">Actor</th>
                      <th className="px-3 py-2">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {filteredLogs.map((l) => (
                      <tr key={l.logId}>
                        <td className="tabular whitespace-nowrap px-3 py-2 text-muted">
                          {formatTimeIST(l.timestampMs)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink">
                          {l.action}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-titanium">
                          {l.actorLabel}
                        </td>
                        <td className="max-w-md truncate px-3 py-2 text-muted">
                          {JSON.stringify(l.metadata)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* ================= TAB 6: PRINTABLE A4 STUDIO ================= */}
        {tab === 'PRINT' && (
          <div className="flex flex-col gap-4">
            <div className="no-print flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSingleReprintId(null);
                  setPrintMode('BADGES');
                }}
                className={cn(
                  'border px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider',
                  printMode === 'BADGES'
                    ? 'border-ink bg-ink text-obsidian'
                    : 'border-hairline bg-graphite text-titanium'
                )}
              >
                Foldable Badges ({badgesData.length})
              </button>
              <button
                type="button"
                onClick={() => setPrintMode('POSTERS')}
                className={cn(
                  'border px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider',
                  printMode === 'POSTERS'
                    ? 'border-ink bg-ink text-obsidian'
                    : 'border-hairline bg-graphite text-titanium'
                )}
              >
                Checkpoint Posters ({postersData.length})
              </button>
              <button
                type="button"
                onClick={() => setPrintMode('RULES')}
                className={cn(
                  'border px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider',
                  printMode === 'RULES'
                    ? 'border-ink bg-ink text-obsidian'
                    : 'border-hairline bg-graphite text-titanium'
                )}
              >
                Rules Poster (A4)
              </button>
              <button
                type="button"
                onClick={() => void loadPrintAssets()}
                className="ml-auto border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
              >
                <RefreshCw className="mr-1.5 inline h-3 w-3" />
                Reload QR Data
              </button>
            </div>

            {printMode === 'BADGES' ? (
              <PrintableBadges
                badges={
                  singleReprintId
                    ? badgesData.filter((b) => b.playerId === singleReprintId)
                    : badgesData
                }
              />
            ) : printMode === 'POSTERS' ? (
              <div className="flex flex-col gap-4">
                {postersData.length > 0 && (
                  <div className="no-print flex flex-wrap gap-2 border border-hairline bg-graphite p-3">
                    <span className="self-center font-mono text-[10px] uppercase tracking-wider text-muted">
                      Launch Live Rotating Kiosk:
                    </span>
                    {postersData.map((p) => (
                      <Link
                        key={p.checkpointId}
                        href={`/kiosk/${p.checkpointId}`}
                        target="_blank"
                        className="border border-amber-signal/50 bg-obsidian px-2.5 py-1 font-mono text-[10px] text-amber-bright hover:bg-amber-signal hover:text-obsidian"
                      >
                        {p.sectorName} ↗
                      </Link>
                    ))}
                  </div>
                )}
                <PrintableCheckpoints
                  checkpoints={postersData}
                  showRotatingPin={Boolean(gs?.activeWave?.requireRotatingCode)}
                />
              </div>
            ) : (
              <PrintableRulesPoster />
            )}
          </div>
        )}

        {/* ================= TAB 7: COMMITTEE DEMO MODE ================= */}
        {tab === 'DEMO' && (
          <div className="mx-auto flex max-w-2xl flex-col gap-5 border border-hairline bg-graphite p-6">
            <div>
              <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-amber-bright">
                <Sparkles className="h-4 w-4" />
                Committee Demo Mode (60-Second Faculty Showcase)
              </span>
              <p className="mt-2 text-xs leading-relaxed text-titanium">
                Seed 16 realistic SKIT Jaipur student personas flagged <code className="text-ink">isDemo: true</code>, open the big-screen <code className="text-ink">/display</code> wall in a second tab, and step through live eliminations, Blackout Waves, camper pings, and shrinking zones. Wipe demo data cleanly without touching real registrations!
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Seed Demo Players', () =>
                    apiFetch('/api/admin/demo/seed', {
                      method: 'POST',
                      requireAuth: true,
                    })
                  )
                }
                className="bg-amber-signal py-3 font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
              >
                1. Seed 16 Demo Players
              </button>

              <Link
                href="/display"
                target="_blank"
                className="flex items-center justify-center gap-2 border border-ink bg-obsidian py-3 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:bg-carbon"
              >
                <ExternalLink className="h-4 w-4" />
                2. Open /display Tab
              </Link>

              <Link
                href="/admin/cast"
                target="_blank"
                className="flex items-center justify-center gap-2 border border-amber-signal/60 bg-amber-signal/10 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian"
              >
                <Mic className="h-4 w-4" />
                Open /admin/cast Booth
              </Link>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Tension Cue Burst', () =>
                    apiFetch('/api/admin/demo/caster-burst', {
                      method: 'POST',
                      requireAuth: true,
                    })
                  )
                }
                className="border border-crimson/70 bg-crimson/15 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
              >
                Fire Tension Cue Burst (2m)
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Demo Evidence Report', async () => {
                    const ev = await generateSyntheticDemoEvidence();
                    return apiFetch('/api/admin/demo/compliance-evidence', {
                      method: 'POST',
                      requireAuth: true,
                      body: JSON.stringify({
                        evidence: {
                          mimeType: ev.mimeType,
                          base64: ev.base64,
                          width: ev.width,
                          height: ev.height,
                          captureSource: 'DEMO_SYNTHETIC',
                        },
                      }),
                    });
                  })
                }
                className="border border-amber-signal/70 bg-amber-signal/15 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian disabled:opacity-40"
              >
                Demo Photo Report (Synthetic)
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction('Auto-Simulate', () =>
                    apiFetch('/api/admin/demo/simulate-step', {
                      method: 'POST',
                      requireAuth: true,
                      body: JSON.stringify({ type: 'AUTO' }),
                    })
                  )
                }
                className="sm:col-span-2 bg-crimson py-3.5 font-mono text-xs font-bold uppercase tracking-[0.18em] text-ink hover:bg-crimson-bright disabled:opacity-40"
              >
                3. Auto-Simulate Next Event
              </button>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction('Demo Intermission + Stage R2', async () => {
                  await apiFetch('/api/admin/game/intermission', {
                    method: 'POST',
                    requireAuth: true,
                    body: JSON.stringify({
                      action: 'START',
                      durationMinutes: 45,
                      openPassDesk: true,
                    }),
                  });
                  return apiFetch('/api/admin/game/reshuffle-loop', {
                    method: 'POST',
                    requireAuth: true,
                    body: JSON.stringify({ commitMode: 'STAGE_FOR_DISPATCH' }),
                  });
                })
              }
              className="w-full border border-amber-signal bg-amber-signal/15 py-2.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian disabled:opacity-40"
            >
              Demo: Start Intermission + Stage R2
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction('Seed 5 Demo Photo-Tags', async () => {
                  const ev = await generateSyntheticDemoEvidence();
                  return apiFetch('/api/admin/demo/photo-tags', {
                    method: 'POST',
                    requireAuth: true,
                    body: JSON.stringify({
                      evidence: {
                        mimeType: ev.mimeType,
                        base64: ev.base64,
                        width: ev.width,
                        height: ev.height,
                        captureSource: 'DEMO_SYNTHETIC',
                      },
                    }),
                  });
                })
              }
              className="w-full border border-crimson bg-crimson/15 py-2.5 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
            >
              Demo: Seed 5 Photo-Tags (Incl. Mutual Race!)
            </button>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(
                [
                  'SIM_GPS_OFF',
                  'SIM_OFFLINE',
                  'STEP_YELLOW_ZONE',
                  'CROSS_RED_ZONE',
                  'MANHUNT_WAVE_30S',
                  'END_WAVE_DARK',
                  'MOVE_PLAYERS',
                  'REVEAL_SWEEP',
                  'SAFE_ZONE_ELIMINATE',
                  'TAG',
                  'BADGE_REPORT',
                ] as const
              ).map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(t, () =>
                      apiFetch('/api/admin/demo/simulate-step', {
                        method: 'POST',
                        requireAuth: true,
                        body: JSON.stringify({ type: t }),
                      })
                    )
                  }
                  className={cn(
                    'border py-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider hover:border-ink hover:text-ink',
                    t === 'MANHUNT_WAVE_30S' || t === 'SAFE_ZONE_ELIMINATE' || t === 'CROSS_RED_ZONE' || t === 'SIM_OFFLINE'
                      ? 'border-crimson bg-crimson/20 text-crimson-bright'
                      : t === 'END_WAVE_DARK' || t === 'REVEAL_SWEEP' || t === 'BADGE_REPORT' || t === 'STEP_YELLOW_ZONE' || t === 'SIM_GPS_OFF'
                        ? 'border-amber-signal/60 bg-amber-signal/10 text-amber-bright'
                        : 'border-hairline-active bg-carbon text-titanium'
                  )}
                >
                  {t === 'SIM_GPS_OFF'
                    ? 'Sim GPS Off (20s Left)'
                    : t === 'SIM_OFFLINE'
                      ? 'Sim Offline / Closed'
                      : t === 'STEP_YELLOW_ZONE'
                    ? 'Step Yellow Zone (20s)'
                    : t === 'CROSS_RED_ZONE'
                      ? 'Cross Red Zone (Out)'
                      : t === 'MANHUNT_WAVE_30S'
                    ? 'Launch 30s Manhunt Wave'
                    : t === 'END_WAVE_DARK'
                      ? 'End Wave (Go Dark)'
                      : t === 'MOVE_PLAYERS'
                        ? 'Move Players'
                        : t === 'REVEAL_SWEEP'
                          ? '10s Global Reveal'
                          : t === 'SAFE_ZONE_ELIMINATE'
                            ? 'Safe Zone Elim'
                            : t === 'BADGE_REPORT'
                              ? 'Back QR Report'
                              : 'Simulate Tag'}
                </button>
              ))}
            </div>

            <div className="border border-amber-signal/50 bg-amber-signal/10 px-4 py-3 font-mono text-[11px] leading-relaxed text-amber-bright">
              <strong>Broadcast Test Sync Ping (Calibration Blitz):</strong> Tell everyone on the lawn to open <span className="text-ink">/play</span> → tap <strong>Sound/Haptics</strong> → press <strong>Test Pulse &amp; Sync Clock</strong>. Then unmute Stage Audio on <strong>either</strong> <span className="text-ink">/display</span> or <span className="text-ink">/admin/cast</span> (not both!) and launch a 30s Demo Wave with 3s pre-roll to confirm synced 3-2-1 horn drops and 10s accelerating countdown ticks.
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(
                  'Wipe Demo Data',
                  () =>
                    apiFetch('/api/admin/demo/cleanup', {
                      method: 'POST',
                      requireAuth: true,
                    }),
                  'Remove ONLY isDemo: true players? Real registered participants will remain untouched.'
                )
              }
              className="mt-2 flex items-center justify-center gap-2 border border-crimson/50 bg-crimson/10 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Wipe Demo Data Only
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
