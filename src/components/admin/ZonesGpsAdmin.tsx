'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  Download,
  Loader2,
  Save,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import { ZoneDrawMap } from '@/components/admin/ZoneDrawMap';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { GPS_PRESET_CONFIG } from '@/lib/constants';
import { cn } from '@/lib/cn';
import type {
  GeoPoint,
  GeoZoneDoc,
  GeoZoneType,
  GpsSettingsDoc,
  SectorDoc,
  TrackingPreset,
} from '@/types/game';

interface ZonesGpsAdminProps {
  sectors: SectorDoc[];
  onToast: (text: string, kind?: 'ok' | 'err') => void;
}

export function ZonesGpsAdmin({ sectors, onToast }: ZonesGpsAdminProps) {
  const [settings, setSettings] = useState<GpsSettingsDoc | null>(null);
  const [quota, setQuota] = useState<{
    writesPerPlayer: number;
    totalWrites: number;
    exceedsSparkFreeTier: boolean;
  } | null>(null);
  const [zones, setZones] = useState<GeoZoneDoc[]>([]);
  const [busy, setBusy] = useState(false);

  // Calibration input
  const [centerText, setCenterText] = useState('');

  // Zone drawer state
  const [draftName, setDraftName] = useState('');
  const [draftCode, setDraftCode] = useState('RED');
  const [draftType, setDraftType] = useState<GeoZoneType>('RED_ZONE');
  const [draftOverride, setDraftOverride] = useState<GeoZoneDoc['enforcementOverride']>('DEFAULT');
  const [draftSectorId, setDraftSectorId] = useState<string>('');
  const [draftVertices, setDraftVertices] = useState<GeoPoint[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [sRes, zRes] = await Promise.all([
        apiFetch<{
          ok: true;
          settings: GpsSettingsDoc;
          quotaEstimate: {
            writesPerPlayer: number;
            totalWrites: number;
            exceedsSparkFreeTier: boolean;
          };
        }>('/api/admin/gps/settings', { requireAuth: true }),
        apiFetch<{ ok: true; zones: GeoZoneDoc[] }>('/api/admin/zones', {
          requireAuth: true,
        }),
      ]);
      setSettings(sRes.settings);
      setQuota(sRes.quotaEstimate);
      setZones(zRes.zones);
      setCenterText(
        `${sRes.settings.campusCenter.lat.toFixed(6)}, ${sRes.settings.campusCenter.lng.toFixed(6)}`
      );
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to load GPS settings.', 'err');
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveSettingsPatch = async (patch: Partial<GpsSettingsDoc>) => {
    setBusy(true);
    try {
      const res = await apiFetch<{
        ok: true;
        settings: GpsSettingsDoc;
        quotaEstimate: {
          writesPerPlayer: number;
          totalWrites: number;
          exceedsSparkFreeTier: boolean;
        };
      }>('/api/admin/gps/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify(patch),
      });
      setSettings(res.settings);
      setQuota(res.quotaEstimate);
      onToast('GPS settings saved & synced to live players.', 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to save GPS settings.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const calibrateWithMyGps = () => {
    if (!navigator.geolocation) {
      onToast('Browser does not support GPS.', 'err');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Math.round(pos.coords.latitude * 1e6) / 1e6;
        const lng = Math.round(pos.coords.longitude * 1e6) / 1e6;
        setCenterText(`${lat}, ${lng}`);
        void saveSettingsPatch({
          campusCenter: {
            lat,
            lng,
            defaultZoom: settings?.campusCenter.defaultZoom ?? 17,
            isCalibrated: true,
          },
        });
      },
      () => onToast('GPS permission denied or unavailable.', 'err'),
      { enableHighAccuracy: true, timeout: 10_000 }
    );
  };

  const calibrateFromText = () => {
    const parts = centerText.split(',').map((s) => Number(s.trim()));
    if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
      onToast('Paste coordinates as "lat, lng" (e.g. from Google Maps).', 'err');
      return;
    }
    void saveSettingsPatch({
      campusCenter: {
        lat: parts[0],
        lng: parts[1],
        defaultZoom: settings?.campusCenter.defaultZoom ?? 17,
        isCalibrated: true,
      },
    });
  };

  const handleSaveZone = async () => {
    if (draftName.trim().length < 2 || draftVertices.length < 3) {
      onToast('Enter a zone name and place at least 3 vertices on the map.', 'err');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/zones', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          name: draftName.trim(),
          shortCode: (draftCode || 'ZONE').trim().toUpperCase().slice(0, 10),
          type: draftType,
          polygon: draftVertices,
          linkedSectorId: draftSectorId || null,
          active: true,
          enforcementOverride: draftOverride,
        }),
      });
      setDraftName('');
      setDraftVertices([]);
      setDraftSectorId('');
      onToast('Zone polygon saved.', 'ok');
      void loadAll();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Could not save zone.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleZone = async (z: GeoZoneDoc) => {
    try {
      await apiFetch(`/api/admin/zones/${z.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({ active: !z.active }),
      });
      void loadAll();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to update zone.', 'err');
    }
  };

  const handleDeleteZone = async (id: string) => {
    if (!window.confirm('Delete this zone polygon permanently?')) return;
    try {
      await apiFetch(`/api/admin/zones/${id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      onToast('Zone deleted.', 'ok');
      void loadAll();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to delete zone.', 'err');
    }
  };

  const exportGeoJson = () => {
    const fc = {
      type: 'FeatureCollection',
      features: zones.map((z) => ({
        type: 'Feature',
        properties: {
          name: z.name,
          shortCode: z.shortCode,
          zoneType: z.type,
          linkedSectorId: z.linkedSectorId,
          active: z.active,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              ...z.polygon.map((p) => [p.lng, p.lat]),
              [z.polygon[0].lng, z.polygon[0].lat],
            ],
          ],
        },
      })),
    };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'blackout-campus-zones.geojson';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importGeoJson = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text) as {
        features?: Array<{
          properties?: {
            name?: string;
            shortCode?: string;
            zoneType?: GeoZoneType;
            linkedSectorId?: string | null;
          };
          geometry?: { type?: string; coordinates?: number[][][] };
        }>;
      };
      const features = json.features ?? [];
      let count = 0;
      for (const f of features) {
        if (f.geometry?.type !== 'Polygon' || !f.geometry.coordinates?.[0]) continue;
        const rawRing = f.geometry.coordinates[0];
        const pts = rawRing
          .slice(0, rawRing.length > 3 ? -1 : rawRing.length)
          .map(([lng, lat]) => ({ lat, lng }));
        if (pts.length < 3) continue;
        await apiFetch('/api/admin/zones', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            name: f.properties?.name || `Imported Zone ${count + 1}`,
            shortCode: (f.properties?.shortCode || 'IMP').slice(0, 10),
            type: f.properties?.zoneType || 'RED_ZONE',
            polygon: pts,
            linkedSectorId: f.properties?.linkedSectorId ?? null,
            active: true,
          }),
        });
        count++;
      }
      onToast(`Imported ${count} zone polygon(s) from GeoJSON.`, 'ok');
      void loadAll();
    } catch {
      onToast('Invalid GeoJSON file.', 'err');
    }
  };

  const purgeAllGps = async () => {
    if (
      !window.confirm(
        'POST-EVENT PRIVACY PURGE: Delete ALL stored GPS fixes and reveal snapshots permanently?'
      )
    ) {
      return;
    }
    if (!window.confirm('Second confirmation: This cannot be undone. Proceed?')) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>('/api/admin/gps/purge', {
        method: 'POST',
        requireAuth: true,
      });
      onToast(res.message, 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Purge failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return (
      <div className="py-12 text-center text-muted">
        <Loader2 className="mx-auto h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Uncalibrated Campus Center Banner */}
      {!settings.campusCenter.isCalibrated && (
        <div className="flex flex-wrap items-center justify-between gap-3 border border-amber-signal bg-amber-signal/15 p-4 text-xs text-amber-bright">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong>Campus center uncalibrated</strong> — stand at the Main Ground and click &lsquo;Use My GPS&rsquo;, or paste exact lat, lng from Google Maps.
            </span>
          </div>
          <button
            type="button"
            onClick={calibrateWithMyGps}
            className="touch-target inline-flex items-center gap-1.5 bg-amber-signal px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
          >
            <Crosshair className="h-3.5 w-3.5" />
            Use My GPS
          </button>
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-amber-signal/30 pt-3">
            <button
              type="button"
              onClick={() =>
                void saveSettingsPatch({
                  yellowZonesEnabled: !(settings.yellowZonesEnabled !== false),
                })
              }
              className={cn(
                'border px-2.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                settings.yellowZonesEnabled !== false
                  ? 'border-amber-signal bg-amber-signal/20 text-amber-bright'
                  : 'border-hairline bg-obsidian text-muted'
              )}
            >
              Yellow Buffers: {settings.yellowZonesEnabled !== false ? 'ON' : 'OFF'}
            </button>
            {(
              [
                ['defaultYellowBufferMeters', 'Buffer (m)', 5, 30, 12],
                ['boundaryYellowBufferMeters', 'Boundary Strip (m)', 5, 25, 10],
                ['yellowTimerSeconds', 'Timer (s)', 10, 60, 20],
                ['yellowGraceSeconds', 'Grace (s)', 0, 8, 3],
                ['yellowReentryCooldownSeconds', 'Re-Entry CD (s)', 0, 60, 15],
              ] as const
            ).map(([key, label, min, max, fallback]) => (
              <label key={key} className="flex items-center gap-1.5 font-mono text-[9px] uppercase text-muted">
                {label}
                <input
                  type="number"
                  min={min}
                  max={max}
                  defaultValue={settings[key] ?? fallback}
                  onBlur={(e) =>
                    void saveSettingsPatch({
                      [key]: Math.max(min, Math.min(max, Number(e.target.value) || fallback)),
                    })
                  }
                  className="w-14 border border-hairline-active bg-obsidian px-1.5 py-1 text-xs text-ink"
                />
              </label>
            ))}
            <select
              value={settings.yellowTimerPolicy ?? 'RESUME_ON_QUICK_REENTRY'}
              onChange={(e) =>
                void saveSettingsPatch({
                  yellowTimerPolicy: e.target.value as GpsSettingsDoc['yellowTimerPolicy'],
                })
              }
              className="border border-hairline-active bg-obsidian px-2 py-1 text-[10px] text-ink"
            >
              <option value="RESUME_ON_QUICK_REENTRY">Resume on Quick Re-Entry</option>
              <option value="CUMULATIVE_MATCH_BANK">Cumulative Match Bank</option>
              <option value="RESET_EACH_ENTRY">Reset Each Entry</option>
            </select>
          </div>
        </div>
      )}

      {/* Calibration + Tracking Preset + Quota Calculator */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="border border-hairline bg-graphite p-4">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
            Campus Center Calibration
          </h3>
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={centerText}
              onChange={(e) => setCenterText(e.target.value)}
              placeholder="lat, lng"
              className="touch-target flex-1 border border-hairline-active bg-obsidian px-3 font-mono text-xs text-ink"
            />
            <button
              type="button"
              onClick={calibrateFromText}
              className="touch-target bg-ink px-4 font-mono text-[10px] font-bold uppercase text-obsidian"
            >
              Set
            </button>
            <button
              type="button"
              onClick={calibrateWithMyGps}
              className="touch-target inline-flex items-center gap-1 border border-emerald-signal/50 bg-emerald-signal/10 px-3 font-mono text-[10px] font-semibold uppercase text-emerald-bright"
            >
              <Crosshair className="h-3.5 w-3.5" />
              GPS
            </button>
          </div>

          <div className="mt-4 border-t border-hairline pt-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
              Tracking Preset & Fest-Day Write Estimate (100 players × 4h)
            </p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(['SPARK_SAVER_60S', 'BALANCED_20S', 'FINALE_8S'] as TrackingPreset[]).map(
                (p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void saveSettingsPatch({ trackingPreset: p })}
                    className={cn(
                      'border p-2 text-center font-mono text-[10px] font-semibold uppercase',
                      settings.trackingPreset === p
                        ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                        : 'border-hairline bg-carbon text-titanium hover:text-ink'
                    )}
                  >
                    {GPS_PRESET_CONFIG[p].label}
                  </button>
                )
              )}
            </div>
            {quota && (
              <p
                className={cn(
                  'tabular mt-2 font-mono text-[10px]',
                  quota.exceedsSparkFreeTier ? 'text-amber-bright' : 'text-emerald-bright'
                )}
              >
                Est. {quota.totalWrites.toLocaleString()} writes/day ({quota.writesPerPlayer}/player)
                {quota.exceedsSparkFreeTier
                  ? ' — Exceeds Spark 20k/day free tier (upgrade to Blaze or use 60s).'
                  : ' — Fits safely inside Spark free tier.'}
              </p>
            )}
          </div>
        </section>

        {/* Enforcement & Reveal Controls */}
        <section className="flex flex-col gap-3 border border-hairline bg-graphite p-4 text-xs">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
            Red Zone & Wave Reveal Controls
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Enforcement</span>
              <select
                value={settings.redZoneEnforcementMode}
                onChange={(e) =>
                  void saveSettingsPatch({
                    redZoneEnforcementMode: e.target.value as GpsSettingsDoc['redZoneEnforcementMode'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="LOCK_UNTIL_RELEASE">Lock Until Release</option>
                <option value="ELIMINATE_AND_BRIDGE">Eliminate & Bridge Loop</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Release Mode</span>
              <select
                value={settings.restrictionReleaseMode}
                onChange={(e) =>
                  void saveSettingsPatch({
                    restrictionReleaseMode: e.target.value as GpsSettingsDoc['restrictionReleaseMode'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="MARSHAL_OR_ADMIN_APPROVAL">Marshal/Admin Approval</option>
                <option value="AUTO_ON_SAFE_RETURN">Auto on Safe Return</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Reveal Identity</span>
              <select
                value={settings.revealIdentityMode}
                onChange={(e) =>
                  void saveSettingsPatch({
                    revealIdentityMode: e.target.value as GpsSettingsDoc['revealIdentityMode'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="TARGET_HIGHLIGHTED">Target Highlighted (Default)</option>
                <option value="ANONYMOUS_BLIPS">Anonymous Blips Only</option>
                <option value="NAMED_BLIPS">Named Blips (BLK-XXX)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Hunter View</span>
              <select
                value={settings.hunterVisibilityMode}
                onChange={(e) =>
                  void saveSettingsPatch({
                    hunterVisibilityMode: e.target.value as GpsSettingsDoc['hunterVisibilityMode'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="WAVE_ONLY_LIVE">Wave-Only Manhunt (Default)</option>
                <option value="ALWAYS_LIVE_TARGET">Always Live Target</option>
                <option value="SECTOR_PING_ONLY">Sector Ping Only</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Safe Zone Policy</span>
              <select
                value={settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY'}
                onChange={(e) =>
                  void saveSettingsPatch({
                    safeZonePolicy: e.target.value as GpsSettingsDoc['safeZonePolicy'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="ELIMINATE_IMMEDIATELY">Eliminate Immediately (Default)</option>
                <option value="LOCK_UNTIL_RELEASE">Lock Until Release</option>
                <option value="NON_TAG_ONLY">Non-Tag Only</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Dual Finalist Violation</span>
              <select
                value={settings.dualFinalistViolationMode ?? 'ADMIN_REVIEW'}
                onChange={(e) =>
                  void saveSettingsPatch({
                    dualFinalistViolationMode: e.target.value as GpsSettingsDoc['dualFinalistViolationMode'],
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
              >
                <option value="ADMIN_REVIEW">Pause for Admin Review</option>
                <option value="TIEBREAKER">Tags Tiebreaker</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Safe Zone Max Acc (m)</span>
              <input
                type="number"
                min={5}
                max={100}
                defaultValue={settings.safeZoneMaxAccuracyMeters ?? 25}
                onBlur={(e) =>
                  void saveSettingsPatch({
                    safeZoneMaxAccuracyMeters: Math.max(5, Math.min(100, Number(e.target.value) || 25)),
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 font-mono text-xs text-ink"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase text-muted">Safe Zone Buffer (m)</span>
              <input
                type="number"
                min={0}
                max={15}
                defaultValue={settings.safeZoneEdgeBufferMeters ?? 3}
                onBlur={(e) =>
                  void saveSettingsPatch({
                    safeZoneEdgeBufferMeters: Math.max(0, Math.min(15, Number(e.target.value) || 3)),
                  })
                }
                className="touch-target border border-hairline-active bg-obsidian px-2 font-mono text-xs text-ink"
              />
            </label>
          </div>
          <p className="text-[10px] leading-relaxed text-muted">
            Privacy note: Browsers cannot prevent screenshots during a live Reveal sweep — default mode strips player names and hunter links.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <label className="flex items-center gap-1.5 text-[11px] text-titanium">
              <input
                type="checkbox"
                checked={settings.autoRevealAfterWave}
                onChange={(e) =>
                  void saveSettingsPatch({ autoRevealAfterWave: e.target.checked })
                }
              />
              Auto-Reveal after Wave Close
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-titanium">
              <input
                type="checkbox"
                checked={settings.marshalCanViewAllGps}
                onChange={(e) =>
                  void saveSettingsPatch({ marshalCanViewAllGps: e.target.checked })
                }
              />
              Marshal All-GPS View
            </label>
          </div>
          {/* 5-Minute Liveness Watchdog Settings */}
          <div className="mt-2 border-t border-hairline pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-ink">
                5-Min Liveness Watchdog (GPS / Offline / App Closed)
              </span>
              <button
                type="button"
                onClick={() =>
                  void saveSettingsPatch({
                    livenessWatchdogEnabled: !(settings.livenessWatchdogEnabled !== false),
                  })
                }
                className={cn(
                  'border px-2 py-1 font-mono text-[9px] font-bold uppercase',
                  settings.livenessWatchdogEnabled !== false
                    ? 'border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                    : 'border-hairline bg-obsidian text-muted'
                )}
              >
                {settings.livenessWatchdogEnabled !== false ? 'ENABLED' : 'OFF'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="font-mono text-[9px] uppercase text-muted">Mode</span>
                <select
                  value={settings.livenessEnforcementMode ?? 'AUTO_ELIMINATE'}
                  onChange={(e) =>
                    void saveSettingsPatch({
                      livenessEnforcementMode: e.target.value as GpsSettingsDoc['livenessEnforcementMode'],
                    })
                  }
                  className="touch-target border border-hairline-active bg-obsidian px-2 text-[11px] text-ink"
                >
                  <option value="AUTO_ELIMINATE">Auto Eliminate</option>
                  <option value="PREVIEW_CONFIRM">Preview / Confirm</option>
                </select>
              </label>
              {(
                [
                  ['gpsOffTimeoutSeconds', 'GPS Off (s)', 60, 900, 300],
                  ['offlineTimeoutSeconds', 'Offline (s)', 60, 900, 300],
                  ['appClosedTimeoutSeconds', 'App Closed (s)', 60, 900, 300],
                  ['staleWarningAfterSeconds', 'Stale Warn (s)', 30, 300, 75],
                  ['livenessGraceSeconds', 'Grace (s)', 0, 60, 10],
                ] as const
              ).map(([key, label, min, max, fallback]) => (
                <label key={key} className="flex flex-col gap-1">
                  <span className="font-mono text-[9px] uppercase text-muted">{label}</span>
                  <input
                    type="number"
                    min={min}
                    max={max}
                    defaultValue={settings[key] ?? fallback}
                    onBlur={(e) =>
                      void saveSettingsPatch({
                        [key]: Math.max(min, Math.min(max, Number(e.target.value) || fallback)),
                      })
                    }
                    className="touch-target border border-hairline-active bg-obsidian px-2 font-mono text-xs text-ink"
                  />
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiFetch<{ ok: true; message: string }>(
                    '/api/admin/gps/sweep-liveness',
                    { method: 'POST', requireAuth: true }
                  );
                  onToast(res.message, 'ok');
                } catch (err) {
                  const e = err as ApiFetchError;
                  onToast(e.message || 'Sweep failed.', 'err');
                } finally {
                  setBusy(false);
                }
              }}
              className="touch-target mt-2 w-full border border-crimson/60 bg-crimson/10 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
            >
              Sweep Expired Timers Now
            </button>
          </div>
        </section>
      </div>

      {/* Polygon Editor */}
      <section className="flex flex-col gap-3 border border-hairline bg-graphite p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
              Click-to-Draw Campus Zone Editor
            </h3>
            <p className="text-[11px] text-muted">
              Click map to drop polygon vertices; drag numbered handles to adjust.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={exportGeoJson}
              className="touch-target inline-flex items-center gap-1 border border-hairline-active bg-carbon px-3 font-mono text-[10px] uppercase text-titanium hover:text-ink"
            >
              <Download className="h-3.5 w-3.5" />
              Export GeoJSON
            </button>
            <label className="touch-target inline-flex cursor-pointer items-center gap-1 border border-hairline-active bg-carbon px-3 font-mono text-[10px] uppercase text-titanium hover:text-ink">
              <Upload className="h-3.5 w-3.5" />
              Import
              <input
                type="file"
                accept=".json,.geojson"
                className="hidden"
                onChange={(e) => void importGeoJson(e.target.files?.[0])}
              />
            </label>
          </div>
        </div>

        <ZoneDrawMap
          center={{ lat: settings.campusCenter.lat, lng: settings.campusCenter.lng }}
          zoom={settings.campusCenter.defaultZoom ?? 17}
          existingZones={zones}
          draftVertices={draftVertices}
          draftType={draftType}
          onAddVertex={(pt) => setDraftVertices((prev) => [...prev, pt])}
          onMoveVertex={(idx, pt) =>
            setDraftVertices((prev) => prev.map((v, i) => (i === idx ? pt : v)))
          }
        />

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
          <input
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="Zone Name (e.g. Exam Block)"
            className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink sm:col-span-2"
          />
          <select
            value={draftType}
            onChange={(e) => setDraftType(e.target.value as GeoZoneType)}
            className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
          >
            <option value="RED_ZONE">RED ZONE (Eliminate)</option>
            <option value="YELLOW_ZONE">YELLOW ZONE (Warning Timer)</option>
            <option value="PLAY_BOUNDARY">PLAY BOUNDARY (Outer)</option>
            <option value="SAFE_ZONE">SAFE ZONE (No-Tag)</option>
          </select>
          <select
            value={draftSectorId}
            onChange={(e) => setDraftSectorId(e.target.value)}
            className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
          >
            <option value="">Link Sector (Optional)</option>
            {sectors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.status})
              </option>
            ))}
          </select>
          <select
            value={draftOverride}
            onChange={(e) =>
              setDraftOverride(e.target.value as GeoZoneDoc['enforcementOverride'])
            }
            className="touch-target border border-hairline-active bg-obsidian px-2 text-xs text-ink"
          >
            <option value="DEFAULT">Override: Global Default</option>
            <option value="ELIMINATE_IMMEDIATELY">No-Entry (Eliminate)</option>
            <option value="LOCK_UNTIL_RELEASE">Lock Until Release</option>
            <option value="NON_TAG_ONLY">Desk / Water (No-Tag Only)</option>
          </select>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setDraftVertices((prev) => prev.slice(0, -1))}
              className="touch-target flex items-center justify-center border border-hairline-active bg-carbon px-2.5 text-titanium"
              title="Undo vertex"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={busy || draftVertices.length < 3}
              onClick={() => void handleSaveZone()}
              className="touch-target flex flex-1 items-center justify-center gap-1 bg-crimson px-3 font-mono text-[10px] font-bold uppercase text-ink disabled:opacity-40"
            >
              <Save className="h-3.5 w-3.5" />
              Save ({draftVertices.length})
            </button>
          </div>
        </div>

        {/* Saved Zones List */}
        <div className="mt-2 divide-y divide-hairline border border-hairline bg-obsidian">
          {zones.map((z) => (
            <div key={z.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
              <div>
                <p className="font-semibold text-ink">
                  {z.name}{' '}
                  <span className="font-mono text-[9px] uppercase text-muted">
                    ({z.type} • {z.polygon.length} pts{z.linkedSectorId ? ` • linked` : ''})
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleZone(z)}
                  className={cn(
                    'border px-2 py-1 font-mono text-[9px] uppercase',
                    z.active
                      ? 'border-emerald-signal/50 text-emerald-bright'
                      : 'border-hairline text-muted'
                  )}
                >
                  {z.active ? 'ACTIVE' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteZone(z.id)}
                  className="p-1 text-muted hover:text-crimson-bright"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
          {zones.length === 0 && (
            <p className="px-3 py-4 text-center font-mono text-[10px] uppercase text-muted">
              No campus zones drawn yet.
            </p>
          )}
        </div>
      </section>

      {/* Post-Event Privacy Purge */}
      <section className="flex flex-wrap items-center justify-between gap-3 border border-crimson/50 bg-crimson/10 p-4">
        <div>
          <p className="font-mono text-xs font-bold uppercase tracking-[0.16em] text-crimson-bright">
            Post-Event GPS Privacy Purge
          </p>
          <p className="mt-0.5 text-xs text-ink/80">
            Deletes all stored `player_locations` and `reveal_snapshots` docs after Pravah 2027 concludes.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void purgeAllGps()}
          className="touch-target bg-crimson px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-ink hover:bg-crimson-bright disabled:opacity-40"
        >
          Purge All GPS Data
        </button>
      </section>
    </div>
  );
}
