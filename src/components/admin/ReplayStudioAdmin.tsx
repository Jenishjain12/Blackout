'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, Film, Loader2, RefreshCw, Sparkles, Tv } from 'lucide-react';
import { ReplayPlayer } from '@/components/ReplayPlayer';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import type { GameStatePublic, ReplayFullPayload, ReplayPrivacyMode } from '@/types/game';

interface ReplayStudioAdminProps {
  gameState: GameStatePublic | undefined;
  onToast: (text: string, kind?: 'ok' | 'err') => void;
  onRefreshOverview: () => void;
}

export function ReplayStudioAdmin({
  gameState,
  onToast,
  onRefreshOverview,
}: ReplayStudioAdminProps) {
  const [replay, setReplay] = useState<ReplayFullPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadReplay = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: true; replay: ReplayFullPayload }>(
        '/api/admin/replay',
        { requireAuth: true }
      );
      setReplay(res.replay);
    } catch {
      setReplay(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReplay();
  }, [loadReplay]);

  const compileReplay = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/replay/compile',
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      await loadReplay();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Compile failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const seedDemoReplay = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/demo/seed-replay',
        { method: 'POST', requireAuth: true }
      );
      onToast(res.message, 'ok');
      await loadReplay();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to seed demo replay.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const updateSettings = async (patch: {
    replayPublished?: boolean;
    replayPrivacyMode?: ReplayPrivacyMode;
    displayReplayActive?: boolean;
  }) => {
    setBusy(true);
    try {
      await apiFetch('/api/admin/replay/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify(patch),
      });
      onToast('Replay settings updated.', 'ok');
      await loadReplay();
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Update failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const downloadOfflineJson = () => {
    if (!replay) return;
    const blob = new Blob([JSON.stringify(replay)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'blackout-pravah-2027-replay.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
            60-Second Time-Lapse Replay Studio
          </p>
          <p className="mt-1 text-xs text-muted">
            {replay
              ? `${replay.meta.totalPlayers} operatives • ${replay.meta.totalValidPoints} samples • ${replay.meta.chunkCount} chunk(s) • ${replay.meta.totalWaves} waves`
              : 'Compile live telemetry or seed the synthetic 3.5-hour demo match.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void compileReplay()}
            className="touch-target inline-flex items-center gap-1.5 bg-crimson px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:bg-crimson-bright disabled:opacity-40"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
            Compile Game Replay
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void seedDemoReplay()}
            className="touch-target inline-flex items-center gap-1.5 border border-amber-signal bg-amber-signal/15 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-bright disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Seed Full 60s Replay
          </button>
          {replay && (
            <>
              <button
                type="button"
                onClick={downloadOfflineJson}
                className="touch-target inline-flex items-center gap-1 border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-titanium hover:text-ink"
              >
                <Download className="h-3.5 w-3.5" />
                Backup JSON
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void updateSettings({
                    displayReplayActive: !gameState?.displayReplayActive,
                  })
                }
                className={cn(
                  'touch-target inline-flex items-center gap-1.5 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wider',
                  gameState?.displayReplayActive
                    ? 'bg-crimson text-ink'
                    : 'border border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
                )}
              >
                <Tv className="h-3.5 w-3.5" />
                {gameState?.displayReplayActive ? 'Stop on /display' : 'Launch on /display'}
              </button>
            </>
          )}
        </div>
      </div>

      {replay && (
        <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase text-muted">Privacy Mode:</span>
            {(['FULL_NAMES', 'CALLSIGN_ONLY', 'ANONYMOUS'] as ReplayPrivacyMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => void updateSettings({ replayPrivacyMode: m })}
                className={cn(
                  'border px-2.5 py-1 font-mono text-[9px] uppercase',
                  replay.meta.replayPrivacyMode === m
                    ? 'border-ink bg-ink text-obsidian'
                    : 'border-hairline text-titanium'
                )}
              >
                {m.replace('_', ' ')}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 font-mono text-[10px] uppercase text-titanium">
            <input
              type="checkbox"
              checked={replay.meta.replayPublished}
              onChange={(e) =>
                void updateSettings({ replayPublished: e.target.checked })
              }
            />
            Publish to /replay & /display (after ENDED)
          </label>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-muted">
          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
        </div>
      ) : replay ? (
        <ReplayPlayer
          payload={replay}
          showExportControls
          onExportToast={onToast}
        />
      ) : (
        <div className="border border-hairline bg-graphite p-12 text-center">
          <Film className="mx-auto h-8 w-8 text-muted" />
          <p className="mt-2 font-mono text-xs uppercase text-muted">
            Click &ldquo;Seed Full 60s Replay&rdquo; to preview the cinema movie right now.
          </p>
        </div>
      )}
    </div>
  );
}
