'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Loader2, Mic } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import type { CasterConfig } from '@/types/game';

const DEFAULTS: CasterConfig = {
  allowDarkPhaseProximityCues: false,
  minPlayersInSectorForCallout: 3,
  castAllowNamedStreaks: false,
  castCueCooldownSeconds: 60,
  castRefreshIntervalSec: 10,
  casterCanTriggerDisplayBanners: true,
  casterCanTriggerWaves: false,
  casterHinglishFlavor: false,
};

interface Props {
  config?: Partial<CasterConfig>;
  onToast: (text: string, kind: 'ok' | 'err') => void;
  onSaved: () => void;
}

export function CasterConfigPanel({ config, onToast, onSaved }: Props) {
  const [cfg, setCfg] = useState<CasterConfig>({ ...DEFAULTS, ...(config ?? {}) });
  const [saving, setSaving] = useState(false);

  const save = async (next: CasterConfig) => {
    setCfg(next);
    setSaving(true);
    try {
      await apiFetch('/api/admin/caster/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify(next),
      });
      onToast('Caster safety config saved.', 'ok');
      onSaved();
    } catch (e) {
      const err = e as ApiFetchError;
      onToast(err.message || 'Failed to save Caster config.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: keyof CasterConfig) => {
    const val = cfg[key];
    if (typeof val === 'boolean') {
      void save({ ...cfg, [key]: !val });
    }
  };

  return (
    <section className="border border-hairline bg-graphite p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
        <div className="flex items-center gap-2">
          <Mic className="h-3.5 w-3.5 text-amber-bright" />
          <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
            MC / Caster View Safety
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted" />}
          <Link
            href="/admin/cast"
            target="_blank"
            className="inline-flex items-center gap-1.5 border border-amber-signal/60 bg-amber-signal/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-amber-bright hover:bg-amber-signal hover:text-obsidian"
          >
            <ExternalLink className="h-3 w-3" />
            Open /admin/cast
          </Link>
        </div>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {(
          [
            ['allowDarkPhaseProximityCues', 'Dark-Phase Proximity Cues'],
            ['castAllowNamedStreaks', 'Allow Named Active Streaks'],
            ['casterCanTriggerDisplayBanners', 'Caster Can Push Safe Banners'],
            ['casterCanTriggerWaves', 'Caster Can Launch/End Waves'],
            ['casterHinglishFlavor', 'Hinglish MC Script Flavor'],
          ] as Array<[keyof CasterConfig, string]>
        ).map(([k, label]) => {
          const on = Boolean(cfg[k]);
          return (
            <button
              key={k}
              type="button"
              disabled={saving}
              onClick={() => toggle(k)}
              className={cn(
                'flex items-center justify-between border px-3 py-2.5 text-left font-mono text-[10px] uppercase tracking-wider transition-colors',
                on
                  ? 'border-emerald-signal/60 bg-emerald-signal/10 text-emerald-bright'
                  : 'border-hairline bg-obsidian text-muted hover:text-titanium'
              )}
            >
              <span>{label}</span>
              <span className="ml-2 font-bold">{on ? 'ON' : 'OFF'}</span>
            </button>
          );
        })}

        <div className="flex items-center justify-between border border-hairline bg-obsidian px-3 py-2">
          <label className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Min Crowd / Sector
          </label>
          <input
            type="number"
            min={2}
            max={6}
            value={cfg.minPlayersInSectorForCallout}
            onChange={(e) => {
              const v = Math.max(2, Math.min(6, Number(e.target.value) || 3));
              void save({ ...cfg, minPlayersInSectorForCallout: v });
            }}
            className="w-14 border border-hairline-active bg-carbon px-2 py-1 text-center font-mono text-xs text-ink"
          />
        </div>
      </div>

      <p className="mt-3 font-mono text-[10px] text-muted">
        Zero exact GPS coords, target links, or player IDs ever reach{' '}
        <span className="text-titanium">/admin/cast</span>. Dark-phase suppression &amp;{' '}
        <span className="text-titanium">&lt; 2</span> heat-bar masking stay enforced server-side.
      </p>
    </section>
  );
}
