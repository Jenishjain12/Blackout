'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, ExternalLink, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import type { PassBenefit, PassConfig, PassRedemptionDoc, PassRedemptionSlot } from '@/types/game';

interface PassPlayerRow {
  playerId: string;
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  status: string;
  hasPassToken: boolean;
  passVersion: number;
  refreshmentRedemption: PassRedemptionSlot | null;
  jammingRedemption: PassRedemptionSlot | null;
  duplicateAttempts: number;
}

interface PassesAdminPanelProps {
  onToast: (text: string, kind?: 'ok' | 'err') => void;
}

export function PassesAdminPanel({ onToast }: PassesAdminPanelProps) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<PassConfig | null>(null);
  const [kpis, setKpis] = useState({
    totalEligible: 0,
    refreshmentClaimed: 0,
    jammingEntered: 0,
    duplicateAttempts: 0,
    revokedAttempts: 0,
    missingTokens: 0,
  });
  const [players, setPlayers] = useState<PassPlayerRow[]>([]);
  const [recent, setRecent] = useState<PassRedemptionDoc[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'CLAIMED_FOOD' | 'ENTERED_JAMMING' | 'DUPLICATES'>('ALL');

  const loadPasses = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: true;
        passConfig: PassConfig;
        kpis: typeof kpis;
        players: PassPlayerRow[];
        recentRedemptions: PassRedemptionDoc[];
      }>('/api/admin/passes', { requireAuth: true });
      setConfig(res.passConfig);
      setKpis(res.kpis);
      setPlayers(res.players);
      setRecent(res.recentRedemptions);
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to load passes.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  // Visibility-aware polling (pauses automatically when tab is hidden!)
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'hidden') return;
      void loadPasses();
    };
    poll();
    const id = setInterval(poll, 12_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [loadPasses]);

  const updateConfig = async (patch: Partial<PassConfig>) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; passConfig: PassConfig }>(
        '/api/admin/passes/settings',
        { method: 'POST', requireAuth: true, body: JSON.stringify(patch) }
      );
      setConfig(res.passConfig);
      onToast('Pass desk settings updated.', 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to update settings.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const backfill = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/passes/ensure-tokens',
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      void loadPasses();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Backfill failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const override = async (
    playerId: string,
    action: 'MARK_REDEEMED' | 'UNDO_REDEMPTION',
    benefit: PassBenefit
  ) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/passes/${playerId}/override`,
        { method: 'POST', requireAuth: true, body: JSON.stringify({ action, benefit }) }
      );
      onToast(res.message, 'ok');
      void loadPasses();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Override failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const reissuePass = async (playerId: string, name: string) => {
    if (!window.confirm(`Rotate digital Pass QR for ${name}? Old QR stops working instantly.`)) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/players/${playerId}/reissue-pass`,
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      void loadPasses();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Reissue failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const filtered = players.filter((p) => {
    if (filter === 'CLAIMED_FOOD') return Boolean(p.refreshmentRedemption?.redeemed);
    if (filter === 'ENTERED_JAMMING') return Boolean(p.jammingRedemption?.redeemed);
    if (filter === 'DUPLICATES') return p.duplicateAttempts > 0;
    return true;
  });

  if (!config) {
    return (
      <div className="py-12 text-center text-muted">
        <Loader2 className="mx-auto h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'ELIGIBLE', val: kpis.totalEligible, tone: 'text-ink' },
          { label: 'FOOD CLAIMED', val: kpis.refreshmentClaimed, tone: 'text-emerald-bright' },
          { label: 'JAMMING ENTERED', val: kpis.jammingEntered, tone: 'text-amber-bright' },
          { label: 'DUPLICATE BLOCKS', val: kpis.duplicateAttempts, tone: kpis.duplicateAttempts > 0 ? 'text-crimson-bright' : 'text-titanium' },
          { label: 'MISSING TOKENS', val: kpis.missingTokens, tone: kpis.missingTokens > 0 ? 'text-amber-bright' : 'text-muted' },
        ].map((m) => (
          <div key={m.label} className="border border-hairline bg-graphite p-3.5">
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted">{m.label}</p>
            <p className={cn('tabular mt-1.5 font-mono text-2xl font-bold', m.tone)}>{m.val}</p>
          </div>
        ))}
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void updateConfig({ passRedemptionOpen: !config.passRedemptionOpen })}
            className={cn(
              'touch-target border px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider',
              config.passRedemptionOpen
                ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                : 'border-hairline bg-carbon text-muted'
            )}
          >
            Pass Desk: {config.passRedemptionOpen ? 'OPEN' : 'CLOSED'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void updateConfig({ refreshmentOpen: !config.refreshmentOpen })}
            className="touch-target border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-titanium"
          >
            Food: {config.refreshmentOpen ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void updateConfig({ jammingOpen: !config.jammingOpen })}
            className="touch-target border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-titanium"
          >
            Jamming: {config.jammingOpen ? 'ON' : 'OFF'}
          </button>
          <select
            value={config.passRedemptionMode}
            onChange={(e) =>
              void updateConfig({ passRedemptionMode: e.target.value as PassConfig['passRedemptionMode'] })
            }
            className="touch-target border border-hairline-active bg-obsidian px-2 font-mono text-[10px] text-ink"
          >
            <option value="SEPARATE_BENEFITS">Separate (Food + Jamming)</option>
            <option value="COMBINED_SINGLE_SCAN">Combined Single Scan</option>
          </select>
          <label className="flex items-center gap-1.5 font-mono text-[10px] text-titanium">
            <input
              type="checkbox"
              checked={config.allowDisqualifiedPassAccess}
              onChange={(e) => void updateConfig({ allowDisqualifiedPassAccess: e.target.checked })}
            />
            Allow DQ
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void backfill()}
            className="touch-target border border-amber-signal/60 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] font-bold uppercase text-amber-bright"
          >
            Backfill Missing Pass Tokens
          </button>
          <a
            href="/api/admin/passes/export-csv"
            className="touch-target inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-ink"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
          <Link
            href="/marshal/passes"
            target="_blank"
            className="touch-target inline-flex items-center gap-1.5 bg-ink px-3 py-2 font-mono text-[10px] font-bold uppercase text-obsidian"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Scanner
          </Link>
          <button
            type="button"
            onClick={() => void loadPasses()}
            aria-label="Refresh passes"
            className="touch-target border border-hairline bg-carbon px-2.5 text-titanium"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* Filter pills */}
      <div className="flex flex-wrap gap-2">
        {(['ALL', 'CLAIMED_FOOD', 'ENTERED_JAMMING', 'DUPLICATES'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={cn(
              'border px-3 py-1 font-mono text-[10px] uppercase tracking-wider',
              filter === f
                ? 'border-ink bg-ink text-obsidian'
                : 'border-hairline bg-graphite text-titanium'
            )}
          >
            {f.replace('_', ' ')}
          </button>
        ))}
      </div>

      {/* Ledger Table */}
      <div className="overflow-x-auto border border-hairline bg-graphite">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-hairline bg-carbon font-mono text-[10px] uppercase text-muted">
            <tr>
              <th className="px-3 py-2.5">Code</th>
              <th className="px-3 py-2.5">Player</th>
              <th className="px-3 py-2.5">Food</th>
              <th className="px-3 py-2.5">Jamming</th>
              <th className="px-3 py-2.5">Dups</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {filtered.map((p) => (
              <tr key={p.playerId} className="hover:bg-carbon/50">
                <td className="tabular px-3 py-2 font-mono text-muted">{p.publicCode}</td>
                <td className="px-3 py-2">
                  <p className="font-medium text-ink">{p.displayName}</p>
                  <p className="font-mono text-[9px] text-muted">{p.branch} {p.year} • {p.status}</p>
                </td>
                <td className="px-3 py-2 font-mono text-[10px]">
                  {p.refreshmentRedemption?.redeemed ? (
                    <span className="text-emerald-bright">
                      ✓ {formatTimeIST(p.refreshmentRedemption.redeemedAt ?? 0)}
                    </span>
                  ) : (
                    <span className="text-muted">READY</span>
                  )}
                </td>
                <td className="px-3 py-2 font-mono text-[10px]">
                  {p.jammingRedemption?.redeemed ? (
                    <span className="text-amber-bright">
                      ✓ {formatTimeIST(p.jammingRedemption.redeemedAt ?? 0)}
                    </span>
                  ) : (
                    <span className="text-muted">READY</span>
                  )}
                </td>
                <td className="tabular px-3 py-2 font-mono text-[10px] text-crimson-bright">
                  {p.duplicateAttempts}
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="inline-flex flex-wrap justify-end gap-1">
                    {!p.refreshmentRedemption?.redeemed ? (
                      <button
                        type="button"
                        onClick={() => void override(p.playerId, 'MARK_REDEEMED', 'REFRESHMENT')}
                        className="border border-emerald-signal/50 px-2 py-1 font-mono text-[9px] uppercase text-emerald-bright"
                      >
                        Mark Food
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void override(p.playerId, 'UNDO_REDEMPTION', 'REFRESHMENT')}
                        className="border border-hairline px-2 py-1 font-mono text-[9px] uppercase text-titanium"
                      >
                        Undo Food
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void reissuePass(p.playerId, p.displayName)}
                      className="inline-flex items-center gap-1 border border-amber-signal/50 px-2 py-1 font-mono text-[9px] uppercase text-amber-bright"
                    >
                      <RotateCcw className="h-2.5 w-2.5" /> Reissue
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Live Redemption Feed */}
      <div className="border border-hairline bg-graphite p-4">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-ink">
          Recent Pass Scans (Last 40)
        </p>
        <div className="mt-2 max-h-60 divide-y divide-hairline overflow-y-auto text-[11px]">
          {recent.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-2 py-1.5">
              <span>
                <span
                  className={cn(
                    'mr-2 font-mono text-[9px] font-bold uppercase',
                    r.result === 'REDEEMED'
                      ? 'text-emerald-bright'
                      : r.result === 'DUPLICATE_BLOCKED' || r.result === 'REVOKED_BLOCKED'
                        ? 'text-crimson-bright'
                        : 'text-amber-bright'
                  )}
                >
                  {r.result}
                </span>
                <strong className="text-ink">{r.publicCode}</strong> {r.displayName} • {r.benefit}
              </span>
              <span className="tabular font-mono text-[10px] text-muted">
                {r.deskLabel || r.actorRole} • {formatTimeIST(r.redeemedAtMs)}
              </span>
            </div>
          ))}
          {recent.length === 0 && (
            <p className="py-4 text-center font-mono text-[10px] text-muted">No pass scans yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
