'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  Loader2,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  TacticalRadarMap,
  type RadarLine,
  type RadarMarker,
} from '@/components/TacticalRadarMap';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatTimeIST } from '@/lib/cn';
import type {
  ActiveRevealSummary,
  GeoZoneDoc,
  GpsSettingsDoc,
  PlayerRestrictionInfo,
  PlayerStatus,
  SectorDoc,
  YellowZoneState,
} from '@/types/game';

interface AdminLocationItem {
  playerId: string;
  badgeNumber: number;
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  status: PlayerStatus;
  isRestricted: boolean;
  restriction: PlayerRestrictionInfo | null;
  restrictionCount: number;
  yellowZoneState?: YellowZoneState | null;
  safeZoneExemptUntilMs?: number | null;
  safeZoneExemptReason?: string | null;
  eliminationMethod?: string | null;
  livenessStatus?: string;
  secondsSinceSeen?: number;
  livenessRemainingSeconds?: number | null;
  livenessExpiresAtMs?: number | null;
  livenessExemptUntilMs?: number | null;
  livenessExemptReason?: string | null;
  lastClientEvent?: string | null;
  gpsHealth?: string;
  pendingLivenessReview?: boolean;
  pendingLivenessReason?: string | null;
  targetId: string | null;
  tagsCount: number;
  badgeStrikes: number;
  gpsPermissionState: string;
  hasOpenAlert: boolean;
  isDemo: boolean;
  location: {
    lat: number;
    lng: number;
    accuracyMeters: number;
    serverUpdatedAtMs: number;
    ageSeconds: number;
    isStale: boolean;
    gpsStatus: string;
    lastSpeedMps: number;
    lastDistanceJumpMeters: number;
    insideZoneIds: string[];
    insideSafeZoneIds: string[];
    consecutiveRedZoneHits: number;
  } | null;
}

interface LiveRadarAdminProps {
  sectors: SectorDoc[];
  onToast: (text: string, kind?: 'ok' | 'err') => void;
  onRefreshOverview: () => void;
}

export function LiveRadarAdmin({
  sectors,
  onToast,
  onRefreshOverview,
}: LiveRadarAdminProps) {
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<GpsSettingsDoc | null>(null);
  const [zones, setZones] = useState<GeoZoneDoc[]>([]);
  const [players, setPlayers] = useState<AdminLocationItem[]>([]);
  const [activeReveal, setActiveReveal] = useState<ActiveRevealSummary | null>(null);
  const [filter, setFilter] = useState<
    'ALL' | 'ALIVE' | 'GPS_OFF' | 'OFFLINE' | 'APP_CLOSED' | 'EXEMPT' | 'YELLOW' | 'RESTRICTED' | 'ALERTS' | 'ELIMINATED'
  >('ALIVE');
  const [showHuntLines, setShowHuntLines] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadLocations = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: true;
        settings: GpsSettingsDoc;
        zones: GeoZoneDoc[];
        players: AdminLocationItem[];
        activeReveal: ActiveRevealSummary | null;
      }>('/api/admin/locations', { requireAuth: true });
      setSettings(res.settings);
      setZones(res.zones);
      setPlayers(res.players);
      setActiveReveal(res.activeReveal);
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to load live GPS radar.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  const handleTriggerReveal = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string; activeReveal: ActiveRevealSummary }>(
        '/api/admin/gps/trigger-reveal',
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ durationSeconds: settings?.revealDurationSeconds ?? 10 }),
        }
      );
      setActiveReveal(res.activeReveal);
      onToast(res.message, 'ok');
      void loadLocations();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Reveal trigger failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleRestrictAction = async (
    playerId: string,
    action: 'RESTRICT' | 'RELEASE' | 'ELIMINATE_AND_BRIDGE'
  ) => {
    if (
      action === 'ELIMINATE_AND_BRIDGE' &&
      !window.confirm('Eliminate player for Red Zone violation and bridge the loop (0 tag points)?')
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/players/${playerId}/restrict`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ action }),
        }
      );
      onToast(res.message, 'ok');
      void loadLocations();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Action failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleGrantExemption = async (playerId: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/marshal/players/${playerId}/safe-zone-exempt`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ durationMinutes: 10, reason: 'WASHROOM' }),
        }
      );
      onToast(res.message, 'ok');
      void loadLocations();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Exemption failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleSafeZoneEliminate = async (playerId: string) => {
    const firstSafe = zones.find((z) => z.type === 'SAFE_ZONE');
    if (!firstSafe) {
      onToast('Draw at least one SAFE_ZONE polygon first.', 'err');
      return;
    }
    if (!window.confirm(`Eliminate player for Safe Zone entry (${firstSafe.name})?`)) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/players/${playerId}/safe-zone-eliminate`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ zoneId: firstSafe.id }),
        }
      );
      onToast(res.message, 'ok');
      void loadLocations();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Elimination failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleRestorePlayer = async (playerId: string) => {
    if (!window.confirm('Restore this player cleanly back into the active loop (preserving tags)?')) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/players/${playerId}/restore`,
        { method: 'POST', requireAuth: true, body: JSON.stringify({ note: 'Admin undo from Live Radar.' }) }
      );
      onToast(res.message, 'ok');
      void loadLocations();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Restore failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const filtered = useMemo(() => {
    return players.filter((p) => {
      if (filter === 'ALIVE') return p.status === 'ALIVE';
      if (filter === 'GPS_OFF') return p.status === 'ALIVE' && p.livenessStatus === 'GPS_OFF_COUNTDOWN';
      if (filter === 'OFFLINE') return p.status === 'ALIVE' && p.livenessStatus === 'OFFLINE_COUNTDOWN';
      if (filter === 'APP_CLOSED') return p.status === 'ALIVE' && p.livenessStatus === 'APP_CLOSED_COUNTDOWN';
      if (filter === 'EXEMPT') return p.status === 'ALIVE' && p.livenessStatus === 'LIVENESS_EXEMPT';
      if (filter === 'YELLOW') return Boolean(p.yellowZoneState?.active && p.status === 'ALIVE');
      if (filter === 'RESTRICTED') return p.isRestricted;
      if (filter === 'ALERTS') return p.hasOpenAlert || p.location?.gpsStatus === 'LOW_ACCURACY';
      if (filter === 'ELIMINATED') return p.status === 'ELIMINATED' || p.status === 'DISQUALIFIED';
      return true;
    });
  }, [players, filter]);

  const byId = useMemo(() => new Map(players.map((p) => [p.playerId, p])), [players]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;

  const markers: RadarMarker[] = useMemo(() => {
    return filtered
      .filter((p) => p.location !== null)
      .map((p) => {
        const loc = p.location!;
        const inYellow = Boolean(p.yellowZoneState?.active && p.status === 'ALIVE');
        const isGpsOff = p.livenessStatus === 'GPS_OFF_COUNTDOWN';
        const isOffline = p.livenessStatus === 'OFFLINE_COUNTDOWN';
        const isHidden = p.livenessStatus === 'APP_CLOSED_COUNTDOWN';
        const remLabel =
          typeof p.livenessRemainingSeconds === 'number'
            ? ` ${Math.floor(p.livenessRemainingSeconds / 60)}:${String(p.livenessRemainingSeconds % 60).padStart(2, '0')}`
            : '';
        const color = p.isRestricted
          ? '#EF4444'
          : isOffline
            ? '#DC2626'
            : isGpsOff || inYellow
              ? '#F59E0B'
              : isHidden
                ? '#A1A1AA'
                : p.status === 'ELIMINATED' || p.status === 'DISQUALIFIED'
                  ? '#71717A'
                  : loc.isStale || loc.gpsStatus === 'LOW_ACCURACY' || p.hasOpenAlert
                    ? '#D97706'
                    : '#F4F4F5';
        const tag = isGpsOff
          ? ` [GPS${remLabel}]`
          : isOffline
            ? ` [OFF${remLabel}]`
            : isHidden
              ? ` [HIDE${remLabel}]`
              : p.isRestricted
                ? ' [RESTRICTED]'
                : '';
        return {
          id: p.playerId,
          lat: loc.lat,
          lng: loc.lng,
          color,
          radius: p.isRestricted || isGpsOff || isOffline ? 9 : 7,
          accuracyMeters: loc.accuracyMeters,
          label: `${p.publicCode} ${p.displayName}${tag}`,
          pulse: p.isRestricted || isOffline || isGpsOff,
          onClick: () => setSelectedId(p.playerId),
        };
      });
  }, [filtered]);

  const huntLines: RadarLine[] = useMemo(() => {
    if (!showHuntLines) return [];
    const lines: RadarLine[] = [];
    for (const p of players) {
      if (p.status !== 'ALIVE' || !p.targetId || !p.location) continue;
      const t = byId.get(p.targetId);
      if (!t || t.status !== 'ALIVE' || !t.location) continue;
      lines.push({
        id: `${p.playerId}-${t.playerId}`,
        from: { lat: p.location.lat, lng: p.location.lng },
        to: { lat: t.location.lat, lng: t.location.lng },
        color: '#EF4444',
        dashed: true,
      });
    }
    return lines;
  }, [showHuntLines, players, byId]);

  const center = settings?.campusCenter ?? { lat: 26.82, lng: 75.86, defaultZoom: 17, isCalibrated: false };
  const restrictedCount = players.filter((p) => p.isRestricted && p.status === 'ALIVE').length;
  const yellowCount = players.filter((p) => Boolean(p.yellowZoneState?.active && p.status === 'ALIVE')).length;
  const activeHealthyCount = players.filter((p) => p.status === 'ALIVE' && p.livenessStatus === 'ONLINE_ACTIVE').length;
  const gpsOffCount = players.filter((p) => p.status === 'ALIVE' && p.livenessStatus === 'GPS_OFF_COUNTDOWN').length;
  const offlineCount = players.filter((p) => p.status === 'ALIVE' && p.livenessStatus === 'OFFLINE_COUNTDOWN').length;
  const appClosedCount = players.filter((p) => p.status === 'ALIVE' && p.livenessStatus === 'APP_CLOSED_COUNTDOWN').length;
  const exemptLiveCount = players.filter((p) => p.status === 'ALIVE' && p.livenessStatus === 'LIVENESS_EXEMPT').length;
  const timedOutCount = players.filter((p) => p.livenessStatus === 'ELIMINATED_TIMEOUT').length;

  const handleSweepLiveness = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/gps/sweep-liveness',
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      void loadLocations();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Liveness sweep failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleGrantLivenessExempt = async (playerId: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        `/api/admin/players/${playerId}/liveness-exempt`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ durationMinutes: 5, reason: 'PHONE_SWAP' }),
        }
      );
      onToast(res.message, 'ok');
      void loadLocations();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Liveness exemption failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleSweepYellow = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/gps/sweep-yellow',
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      void loadLocations();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Sweep failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border border-emerald-signal/40 bg-emerald-signal/10 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-bright">
        <span>Coordinator View — Always Live (Hunters see target ONLY during active waves)</span>
        <span className="tabular">{players.filter((p) => p.status === 'ALIVE').length} Active Operatives</span>
      </div>

      {/* Live Liveness Health KPI Strip (clickable filter pills) */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {(
          [
            { id: 'ALIVE', label: 'ACTIVE', count: activeHealthyCount, tone: 'text-emerald-bright border-emerald-signal/40' },
            { id: 'GPS_OFF', label: 'GPS OFF', count: gpsOffCount, tone: gpsOffCount > 0 ? 'text-amber-bright border-amber-signal bg-amber-signal/15' : 'text-titanium border-hairline' },
            { id: 'OFFLINE', label: 'OFFLINE', count: offlineCount, tone: offlineCount > 0 ? 'text-crimson-bright border-crimson bg-crimson/15' : 'text-titanium border-hairline' },
            { id: 'APP_CLOSED', label: 'APP CLOSED', count: appClosedCount, tone: appClosedCount > 0 ? 'text-amber-bright border-amber-signal/60' : 'text-titanium border-hairline' },
            { id: 'EXEMPT', label: 'EXEMPT', count: exemptLiveCount, tone: 'text-ink border-hairline-active' },
            { id: 'ELIMINATED', label: 'TIMED OUT', count: timedOutCount, tone: 'text-muted border-hairline' },
          ] as const
        ).map((kpi) => (
          <button
            key={kpi.label}
            type="button"
            onClick={() => setFilter(kpi.id)}
            className={cn(
              'flex flex-col items-start border bg-graphite px-3 py-2 text-left transition hover:border-ink',
              kpi.tone
            )}
          >
            <span className="font-mono text-[9px] uppercase tracking-[0.14em] opacity-80">
              {kpi.label}
            </span>
            <span className="tabular font-mono text-lg font-bold leading-tight">
              {kpi.count}
            </span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-wrap items-center gap-2">
          {(['ALIVE', 'GPS_OFF', 'OFFLINE', 'APP_CLOSED', 'EXEMPT', 'YELLOW', 'RESTRICTED', 'ALERTS', 'ELIMINATED', 'ALL'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={cn(
                'border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
                filter === f
                  ? 'border-ink bg-ink text-obsidian'
                  : f === 'YELLOW' && yellowCount > 0
                    ? 'border-amber-signal bg-amber-signal/15 text-amber-bright'
                    : 'border-hairline bg-carbon text-titanium hover:text-ink'
              )}
            >
              {f === 'YELLOW' ? `IN YELLOW (${yellowCount})` : f}
              {f === 'RESTRICTED' && restrictedCount > 0 ? ` (${restrictedCount})` : ''}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSweepLiveness()}
            className="touch-target inline-flex items-center gap-1.5 border border-crimson/60 bg-crimson/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
          >
            Sweep 5m Timers
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSweepYellow()}
            className="touch-target inline-flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian disabled:opacity-40"
          >
            Sweep Expired Yellow
          </button>
          <button
            type="button"
            onClick={() => setShowHuntLines((v) => !v)}
            className={cn(
              'touch-target inline-flex items-center gap-1.5 border px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider',
              showHuntLines
                ? 'border-crimson bg-crimson/20 text-crimson-bright'
                : 'border-hairline-active bg-carbon text-titanium hover:text-ink'
            )}
          >
            {showHuntLines ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            Admin Eyes Only: Hunt Lines
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTriggerReveal()}
            className="touch-target inline-flex items-center gap-1.5 bg-amber-signal px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
          >
            <Radar className="h-3.5 w-3.5" />
            Trigger Global Reveal ({settings?.revealDurationSeconds ?? 10}s)
          </button>

          <button
            type="button"
            onClick={() => void loadLocations()}
            aria-label="Refresh radar"
            className="touch-target inline-flex items-center justify-center border border-hairline-active bg-carbon px-3 text-titanium hover:text-ink"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {activeReveal && activeReveal.expiresAtMs > Date.now() && (
        <div className="border border-amber-signal bg-amber-signal/15 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-amber-bright">
          GLOBAL REVEAL ACTIVE — Expires {formatTimeIST(activeReveal.expiresAtMs)} • {activeReveal.restrictedCount} restricted
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <TacticalRadarMap
          center={{ lat: center.lat, lng: center.lng }}
          zoom={center.defaultZoom ?? 17}
          zones={zones}
          sectors={sectors}
          markers={markers}
          lines={huntLines}
          safeZonePolicy={settings?.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY'}
          className="h-[520px] w-full"
        />

        {/* Selected Player Side Drawer */}
        <aside className="flex flex-col gap-3 border border-hairline bg-graphite p-4">
          <div className="flex items-center justify-between border-b border-hairline pb-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-ink">
              {selected ? 'Operative Telemetry' : 'Select a Map Dot'}
            </span>
            {selected && (
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="text-muted hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {selected ? (
            <div className="flex flex-col gap-3 text-xs">
              <div>
                <p className="font-mono text-[10px] text-muted">{selected.publicCode}</p>
                <h3 className="text-base font-bold text-ink">{selected.displayName}</h3>
                <p className="font-mono text-[10px] uppercase text-titanium">
                  {selected.branch} • {selected.year} • {selected.status}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 border-y border-hairline py-2.5 font-mono text-[10px]">
                <div>
                  <span className="text-muted">ACCURACY</span>
                  <p className="tabular text-ink">
                    {selected.location ? `±${selected.location.accuracyMeters}m` : 'No fix'}
                  </p>
                </div>
                <div>
                  <span className="text-muted">LAST SEEN</span>
                  <p className="tabular text-ink">
                    {selected.location ? `${selected.location.ageSeconds}s ago` : '—'}
                  </p>
                </div>
                <div>
                  <span className="text-muted">SPEED</span>
                  <p className="tabular text-ink">
                    {selected.location ? `${selected.location.lastSpeedMps} m/s` : '—'}
                  </p>
                </div>
                <div>
                  <span className="text-muted">STRIKES / RESTR</span>
                  <p className="tabular text-ink">
                    {selected.badgeStrikes} / {selected.restrictionCount}
                  </p>
                </div>
              </div>

              {selected.isRestricted && selected.restriction && (
                <div className="border border-crimson/60 bg-crimson/10 p-2.5 text-[11px]">
                  <p className="font-mono text-[10px] font-bold uppercase text-crimson-bright">
                    RESTRICTED: {selected.restriction.zoneName}
                  </p>
                  {selected.restriction.appealNote && (
                    <p className="mt-1 text-ink">Appeal: {selected.restriction.appealNote}</p>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2">
                {selected.isRestricted ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRestrictAction(selected.playerId, 'RELEASE')}
                    className="touch-target inline-flex items-center justify-center gap-1.5 bg-emerald-signal px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Release Player
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || selected.status !== 'ALIVE'}
                    onClick={() => void handleRestrictAction(selected.playerId, 'RESTRICT')}
                    className="touch-target inline-flex items-center justify-center gap-1.5 border border-amber-signal bg-amber-signal/15 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright disabled:opacity-40"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Restrict (Hold)
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy || selected.status !== 'ALIVE'}
                  onClick={() => void handleGrantLivenessExempt(selected.playerId)}
                  className="touch-target border border-amber-signal/60 bg-amber-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-bright disabled:opacity-40"
                >
                  Grant 5m Phone-Swap Exempt
                </button>

                <button
                  type="button"
                  disabled={busy || selected.status !== 'ALIVE'}
                  onClick={() => void handleGrantExemption(selected.playerId)}
                  className="touch-target border border-emerald-signal/50 bg-emerald-signal/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-bright disabled:opacity-40"
                >
                  Grant 10m Exemption
                </button>

                <button
                  type="button"
                  disabled={busy || selected.status !== 'ALIVE'}
                  onClick={() => void handleSafeZoneEliminate(selected.playerId)}
                  className="touch-target border border-amber-signal/60 bg-amber-signal/15 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright disabled:opacity-40"
                >
                  Eliminate (Safe Zone)
                </button>

                {(selected.status === 'DISQUALIFIED' || selected.status === 'ELIMINATED') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRestorePlayer(selected.playerId)}
                    className="touch-target bg-emerald-signal px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
                  >
                    Restore to Loop
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy || selected.status !== 'ALIVE'}
                  onClick={() =>
                    void handleRestrictAction(selected.playerId, 'ELIMINATE_AND_BRIDGE')
                  }
                  className="touch-target border border-crimson bg-crimson/15 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright disabled:opacity-40"
                >
                  Eliminate & Bridge Loop
                </button>
              </div>
            </div>
          ) : (
            <div className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto">
              {filtered.map((p) => (
                <button
                  key={p.playerId}
                  type="button"
                  onClick={() => setSelectedId(p.playerId)}
                  className="flex items-center justify-between border border-hairline bg-obsidian px-3 py-2 text-left text-xs hover:border-hairline-active"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ink">{p.displayName}</p>
                    <p className="font-mono text-[9px] text-muted">
                      {p.publicCode} • {p.location ? `${p.location.ageSeconds}s` : 'NO GPS'}
                      {p.safeZoneExemptUntilMs ? ' • EXEMPT' : ''}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'h-2.5 w-2.5 shrink-0 rounded-full',
                      p.isRestricted
                        ? 'bg-crimson'
                        : p.status === 'ALIVE'
                          ? p.location && !p.location.isStale
                            ? 'bg-emerald-signal'
                            : 'bg-amber-signal'
                          : 'bg-zinc-600'
                    )}
                  />
                </button>
              ))}
              {filtered.length === 0 && (
                <p className="py-6 text-center font-mono text-[10px] uppercase text-muted">
                  No players match filter
                </p>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
