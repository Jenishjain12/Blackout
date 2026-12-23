'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import type { AnomalyAlertDoc } from '@/types/game';

interface AnomalyCounts {
  all: number;
  open: number;
  reviewedOk: number;
  actionTaken: number;
}

interface AnomalyQueueAdminProps {
  onCountsChange?: (openCount: number) => void;
  onActionDone: (message: string, kind?: 'ok' | 'err') => void;
}

export function AnomalyQueueAdmin({
  onCountsChange,
  onActionDone,
}: AnomalyQueueAdminProps) {
  const [filter, setFilter] = useState<'OPEN' | 'REVIEWED_OK' | 'ACTION_TAKEN' | 'ALL'>('OPEN');
  const [alerts, setAlerts] = useState<AnomalyAlertDoc[]>([]);
  const [counts, setCounts] = useState<AnomalyCounts>({
    all: 0,
    open: 0,
    reviewedOk: 0,
    actionTaken: 0,
  });
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchAlerts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: true;
        alerts: AnomalyAlertDoc[];
        counts: AnomalyCounts;
      }>(`/api/admin/anomalies?status=${filter}`, { requireAuth: true });
      setAlerts(res.alerts);
      setCounts(res.counts);
      onCountsChange?.(res.counts.open);
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Failed to load anomaly alerts.', 'err');
    } finally {
      setLoading(false);
    }
  }, [filter, onCountsChange, onActionDone]);

  useEffect(() => {
    void fetchAlerts();
  }, [fetchAlerts]);

  const act = async (
    alert: AnomalyAlertDoc,
    action: 'MARK_BENIGN' | 'EXCLUDE_TOP_HUNTER' | 'ACTION_TAKEN',
    playerId?: string
  ) => {
    if (action === 'EXCLUDE_TOP_HUNTER') {
      if (
        !window.confirm(
          `Exclude ${alert.playerNames[0] || 'this player'} from the Top Hunter award? Standings will recompute immediately.`
        )
      ) {
        return;
      }
    }
    setBusyId(alert.id);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/anomalies/${alert.id}/resolve`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ action, playerId }),
        }
      );
      onActionDone(res.message, 'ok');
      await fetchAlerts();
    } catch (err) {
      const e = err as ApiFetchError;
      onActionDone(e.message || 'Action failed.', 'err');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'OPEN', label: `Open (${counts.open})` },
              { id: 'REVIEWED_OK', label: `Benign (${counts.reviewedOk})` },
              { id: 'ACTION_TAKEN', label: `Action Taken (${counts.actionTaken})` },
              { id: 'ALL', label: `All (${counts.all})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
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

        <button
          type="button"
          onClick={() => void fetchAlerts()}
          className="inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-titanium hover:text-ink"
        >
          <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
          Refresh
        </button>
      </div>

      {loading && alerts.length === 0 ? (
        <div className="border border-hairline bg-graphite py-12 text-center text-muted">
          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
        </div>
      ) : alerts.length === 0 ? (
        <div className="border border-hairline bg-graphite p-10 text-center">
          <ShieldCheck className="mx-auto h-7 w-7 text-emerald-signal" />
          <p className="mt-2 font-mono text-xs uppercase tracking-wider text-titanium">
            Zero {filter === 'ALL' ? '' : filter.toLowerCase().replace('_', ' ')} anomaly alerts
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {alerts.map((a) => (
            <div
              key={a.id}
              className={cn(
                'border bg-graphite p-4',
                a.severity === 'CRITICAL'
                  ? 'border-crimson'
                  : a.severity === 'HIGH'
                    ? 'border-amber-signal/80'
                    : 'border-hairline'
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'border px-2 py-0.5 font-bold',
                      a.severity === 'CRITICAL'
                        ? 'border-crimson bg-crimson/20 text-crimson-bright'
                        : a.severity === 'HIGH'
                          ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                          : 'border-hairline text-titanium'
                    )}
                  >
                    {a.severity}
                  </span>
                  <span className="text-ink">{a.type.replaceAll('_', ' ')}</span>
                  {a.softHintOnly && (
                    <span className="border border-hairline bg-obsidian px-2 py-0.5 text-muted">
                      SOFT HINT (NAT SAFE)
                    </span>
                  )}
                </div>
                <span className="tabular text-muted">{formatTimeIST(a.createdAtMs)}</span>
              </div>

              <p className="mt-2 text-sm text-ink">{a.summary}</p>

              {a.status === 'OPEN' ? (
                <div className="mt-3 flex flex-wrap gap-2 border-t border-hairline pt-3">
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => void act(a, 'MARK_BENIGN')}
                    className="touch-target inline-flex items-center gap-1.5 border border-hairline-active bg-carbon px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-titanium hover:border-ink hover:text-ink"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Mark Benign
                  </button>
                  {a.playerIds.length > 0 && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => void act(a, 'EXCLUDE_TOP_HUNTER', a.playerIds[0])}
                      className="touch-target inline-flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Exclude from Top Hunter
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => void act(a, 'ACTION_TAKEN')}
                    className="touch-target inline-flex items-center gap-1.5 border border-crimson/60 bg-crimson/10 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Mark Action Taken
                  </button>
                </div>
              ) : (
                <p className="mt-2 font-mono text-[10px] uppercase text-muted">
                  Status: {a.status} {a.reviewedBy ? `• by ${a.reviewedBy}` : ''}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
