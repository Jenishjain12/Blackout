'use client';

import { useCallback, useEffect, useState } from 'react';
import { Award, Loader2, RefreshCw, Sparkles, Tv } from 'lucide-react';
import { StoryDossierModal } from '@/components/StoryDossierModal';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn } from '@/lib/cn';

const CEREMONY_ORDER: AwardId[] = [
  'APEX_STRIKE',
  'MARATHONER',
  'THE_GHOST',
  'CLOSEST_CALL',
  'TOP_HUNTER',
  'CHAMPION',
];
import type {
  AdminPlayerRow,
  AwardId,
  AwardsSummaryDoc,
  GameStatePublic,
  PlayerDossierPayload,
} from '@/types/game';

interface AwardsAdminPanelProps {
  gameState: GameStatePublic | undefined;
  players: AdminPlayerRow[];
  onToast: (text: string, kind?: 'ok' | 'err') => void;
  onRefreshOverview: () => void;
}

export function AwardsAdminPanel({
  gameState,
  players,
  onToast,
  onRefreshOverview,
}: AwardsAdminPanelProps) {
  const [summary, setSummary] = useState<AwardsSummaryDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [handleText, setHandleText] = useState(gameState?.storyHandleText ?? '');
  const [eventLabel, setEventLabel] = useState(
    gameState?.storyEventLabel ?? 'PRAVAH 2027 • SKIT JAIPUR'
  );
  const [previewDossier, setPreviewDossier] = useState<PlayerDossierPayload | null>(null);
  const [overrideAwardId, setOverrideAwardId] = useState<AwardId | null>(null);
  const [overridePlayerId, setOverridePlayerId] = useState('');
  const [overrideReason, setOverrideReason] = useState('');

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: true; summary: AwardsSummaryDoc | null }>(
        '/api/admin/awards/compute',
        { requireAuth: true }
      );
      setSummary(res.summary);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const computeNow = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; summary: AwardsSummaryDoc; message: string }>(
        '/api/admin/awards/compute',
        { method: 'POST', requireAuth: true }
      );
      setSummary(res.summary);
      onToast(res.message, 'ok');
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Could not compute awards.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleCeremony = async (next: boolean) => {
    setBusy(true);
    try {
      await apiFetch('/api/admin/awards/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          displayAwardsCarouselActive: next,
          awardsPubliclyVisible: next ? true : gameState?.awardsPubliclyVisible,
        }),
      });
      onToast(
        next ? 'Awards Ceremony Carousel LIVE on /display!' : 'Returned /display to normal ticker.',
        'ok'
      );
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to toggle ceremony.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveBranding = async () => {
    setBusy(true);
    try {
      await apiFetch('/api/admin/awards/settings', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          storyHandleText: handleText.trim(),
          storyEventLabel: eventLabel.trim() || 'PRAVAH 2027 • SKIT JAIPUR',
        }),
      });
      onToast('Story card branding saved.', 'ok');
      onRefreshOverview();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to save branding.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const openDossierPreview = async (playerId: string) => {
    try {
      const res = await apiFetch<{ ok: true; dossier: PlayerDossierPayload }>(
        `/api/admin/players/${playerId}/dossier`,
        { requireAuth: true }
      );
      setPreviewDossier(res.dossier);
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Failed to load player dossier.', 'err');
    }
  };

  const submitOverride = async () => {
    if (!overrideAwardId || !overrideReason.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; summary: AwardsSummaryDoc; message: string }>(
        '/api/admin/awards/override',
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            awardId: overrideAwardId,
            winnerPlayerId: overridePlayerId || null,
            reason: overrideReason.trim(),
          }),
        }
      );
      setSummary(res.summary);
      setOverrideAwardId(null);
      setOverrideReason('');
      onToast(res.message, 'ok');
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Override failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
            Micro-Awards & Stage Ceremony
          </p>
          <p className="mt-1 text-xs text-muted">
            Compute all 6 awards from live telemetry, preview 9:16 winner Story Cards, and launch the LED ceremony carousel.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void computeNow()}
            className="touch-target inline-flex items-center gap-1.5 bg-amber-signal px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Compute & Publish Awards
          </button>
          <button
            type="button"
            disabled={busy || !summary}
            onClick={() => void toggleCeremony(!gameState?.displayAwardsCarouselActive)}
            className={cn(
              'touch-target inline-flex items-center gap-1.5 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider disabled:opacity-40',
              gameState?.displayAwardsCarouselActive
                ? 'bg-crimson text-ink'
                : 'border border-emerald-signal bg-emerald-signal/15 text-emerald-bright'
            )}
          >
            <Tv className="h-3.5 w-3.5" />
            {gameState?.displayAwardsCarouselActive
              ? 'Stop Ceremony on /display'
              : 'Launch Awards Ceremony'}
          </button>
        </div>
      </div>

      {/* Story Card Branding Settings */}
      <div className="grid grid-cols-1 gap-2 border border-hairline bg-graphite p-4 sm:grid-cols-[1fr_1fr_auto]">
        <input
          type="text"
          value={eventLabel}
          onChange={(e) => setEventLabel(e.target.value)}
          placeholder="Event label (e.g. PRAVAH 2027 • SKIT JAIPUR)"
          className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
        />
        <input
          type="text"
          value={handleText}
          onChange={(e) => setHandleText(e.target.value)}
          placeholder="Optional IG handle (leave blank to omit)"
          className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void saveBranding()}
          className="touch-target bg-ink px-4 font-mono text-xs font-bold uppercase tracking-wider text-obsidian"
        >
          Save Branding
        </button>
      </div>

      {loading ? (
        <div className="py-10 text-center text-muted">
          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
        </div>
      ) : summary ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {CEREMONY_ORDER.map((id) => {
            const rec = summary.awards[id];
            return (
              <div
                key={id}
                className="flex flex-col justify-between border border-hairline bg-graphite p-4"
                style={{ borderTopColor: rec.accentHex, borderTopWidth: 2 }}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold uppercase tracking-[0.16em]" style={{ color: rec.accentHex }}>
                      {rec.title}
                    </span>
                    {rec.isManualOverride && (
                      <span className="font-mono text-[9px] uppercase text-amber-bright">
                        OVERRIDE
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted">{rec.subtitle}</p>
                  <p className="tabular mt-3 font-mono text-2xl font-bold text-ink">
                    {rec.metricValueFormatted}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink">
                    {rec.winnerDisplayName
                      ? `${rec.winnerPublicCode} • ${rec.winnerDisplayName}`
                      : 'No qualifying record'}
                  </p>
                  {rec.runnerUpSummary && (
                    <p className="mt-1 font-mono text-[10px] text-muted">
                      Runner-up: {rec.runnerUpSummary.publicCode} {rec.runnerUpSummary.displayName} ({rec.runnerUpSummary.metricValueFormatted})
                    </p>
                  )}
                </div>

                <div className="mt-4 flex gap-2 border-t border-hairline pt-3">
                  {rec.winnerPlayerId && (
                    <button
                      type="button"
                      onClick={() => void openDossierPreview(rec.winnerPlayerId!)}
                      className="touch-target flex flex-1 items-center justify-center gap-1 border border-hairline-active bg-carbon font-mono text-[10px] uppercase text-ink hover:border-ink"
                    >
                      <Sparkles className="h-3 w-3" />
                      Story Card
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setOverrideAwardId(id);
                      setOverridePlayerId(rec.winnerPlayerId ?? '');
                    }}
                    className="touch-target border border-hairline bg-obsidian px-3 font-mono text-[10px] uppercase text-titanium hover:text-ink"
                  >
                    Override
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="border border-hairline bg-graphite p-10 text-center">
          <Award className="mx-auto h-8 w-8 text-muted" />
          <p className="mt-2 font-mono text-xs uppercase text-muted">
            Click &ldquo;Compute & Publish Awards&rdquo; to generate ceremony standings.
          </p>
        </div>
      )}

      {/* Override Modal */}
      {overrideAwardId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-sm border border-hairline bg-graphite p-5">
            <h3 className="font-mono text-xs font-bold uppercase tracking-[0.16em] text-amber-bright">
              Override {overrideAwardId}
            </h3>
            <div className="mt-4 flex flex-col gap-3">
              <select
                value={overridePlayerId}
                onChange={(e) => setOverridePlayerId(e.target.value)}
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              >
                <option value="">No Winner (Blank)</option>
                {players.map((p) => (
                  <option key={p.playerId} value={p.playerId}>
                    {p.publicCode || `#${p.badgeNumber}`} — {p.displayName}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Reason (logged in audit_log)"
                className="touch-target border border-hairline-active bg-obsidian px-3 text-xs text-ink"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setOverrideAwardId(null)}
                  className="touch-target flex-1 border border-hairline bg-carbon font-mono text-xs uppercase text-titanium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!overrideReason.trim() || busy}
                  onClick={() => void submitOverride()}
                  className="touch-target flex-1 bg-amber-signal font-mono text-xs font-bold uppercase text-obsidian disabled:opacity-40"
                >
                  Confirm
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <StoryDossierModal
        open={previewDossier !== null}
        dossier={previewDossier}
        onClose={() => setPreviewDossier(null)}
      />
    </div>
  );
}
