'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Play, Shuffle, Timer } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { cn, formatCountdown } from '@/lib/cn';
import type { GameStatePublic } from '@/types/game';

const ACT_PRESETS = [
  'FIELD RATIONS // FOYER',
  'ACOUSTIC JAMMING // LIVE',
  'DISCO SET // ESCALATION',
  'ROUND 2 BIB CHECK — REPORT TO EXIT',
];

interface IntermissionControlCardProps {
  gameState: GameStatePublic;
  onToast: (text: string, kind?: 'ok' | 'err') => void;
  onRefresh: () => void;
  onOpenPassesTab: () => void;
}

export function IntermissionControlCard({
  gameState,
  onToast,
  onRefresh,
  onOpenPassesTab,
}: IntermissionControlCardProps) {
  const [busy, setBusy] = useState(false);
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [durationMin, setDurationMin] = useState<35 | 45 | 55>(45);
  const [openPassDesk, setOpenPassDesk] = useState(true);

  const isIntermission =
    gameState.phase === 'PAUSED' && gameState.pauseMode === 'INTERMISSION';
  const intermission = gameState.intermissionState;
  const remainingMs = intermission?.resumeAtMs
    ? Math.max(0, intermission.resumeAtMs - Date.now())
    : null;

  const callIntermission = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message?: string }>(
        '/api/admin/game/intermission',
        { method: 'POST', requireAuth: true, body: JSON.stringify(body) }
      );
      if (res.message) onToast(res.message, 'ok');
      setStartModalOpen(false);
      onRefresh();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Intermission action failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleReshuffle = async () => {
    if (
      !window.confirm(
        `Stage a fresh Round 2 loop for ${gameState.aliveCount} alive survivors?\n\n• Round 1 stats, strikes & passes preserved\n• New targets stay SEALED until Start Round 2 Dispatch`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: true; message: string }>(
        '/api/admin/game/reshuffle-loop',
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({ commitMode: 'STAGE_FOR_DISPATCH' }),
        }
      );
      onToast(res.message, 'ok');
      onRefresh();
    } catch (err) {
      const e = err as ApiFetchError;
      onToast(e.message || 'Reshuffle failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={cn(
        'border p-4',
        isIntermission
          ? 'border-amber-signal bg-amber-signal/10'
          : 'border-hairline bg-graphite'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-amber-bright">
            Intermission &amp; Round 2 Dispatch • Round {gameState.currentRoundNumber ?? 1}
          </p>
          <p className="mt-0.5 text-xs text-titanium">
            {isIntermission
              ? `${intermission?.venueLabel || 'Gyanmandir Auditorium'} • All tags, zones & 5m timers frozen.`
              : 'Gyanmandir Auditorium Safe House break mode + fresh Round 2 loop reshuffle.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenPassesTab}
            className="touch-target border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-ink"
          >
            Passes &amp; Rations
          </button>
          <Link
            href="/marshal/passes"
            target="_blank"
            className="touch-target inline-flex items-center gap-1 border border-hairline-active bg-carbon px-3 py-2 font-mono text-[10px] uppercase text-titanium hover:text-ink"
          >
            <ExternalLink className="h-3 w-3" />
            Scanner
          </Link>
          {!isIntermission && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setStartModalOpen(true)}
              className="touch-target bg-amber-signal px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-obsidian"
            >
              Enter Intermission (R1 → Break)
            </button>
          )}
        </div>
      </div>

      {isIntermission && (
        <div className="mt-4 flex flex-col gap-3 border-t border-amber-signal/30 pt-3">
          <div className="border border-amber-signal/50 bg-obsidian/70 px-3 py-2 text-[11px] text-amber-bright">
            Reminder: Verify Gyanmandir Auditorium zone override is set to{' '}
            <strong className="font-mono">NON_TAG_ONLY</strong> before releasing Round 2 players — toggle back to{' '}
            <strong className="font-mono">NO-ENTRY</strong> once Scatter ends!
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ACT_PRESETS.map((act) => (
              <button
                key={act}
                type="button"
                disabled={busy}
                onClick={() => void callIntermission({ action: 'UPDATE', actLabel: act })}
                className={cn(
                  'border px-2.5 py-1.5 font-mono text-[10px] uppercase',
                  intermission?.actLabel === act
                    ? 'border-amber-signal bg-amber-signal text-obsidian font-bold'
                    : 'border-hairline bg-obsidian text-titanium hover:text-ink'
                )}
              >
                {act.split(' // ')[0]}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => void callIntermission({ action: 'UPDATE', durationMinutes: 10 })}
              className="border border-hairline-active bg-obsidian px-2.5 py-1.5 font-mono text-[10px] text-ink"
            >
              <Timer className="mr-1 inline h-3 w-3" />
              Set 10m
            </button>
            {remainingMs !== null && (
              <span className="tabular font-mono text-xs font-bold text-amber-bright">
                R2 IN {formatCountdown(remainingMs)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {gameState.gameMode === 'FREE_FOR_ALL' ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onToast('Round 2 scatter ready — no loop reshuffle needed in Free-For-All mode.', 'ok')
                  }
                  className="touch-target inline-flex items-center gap-1.5 border border-emerald-signal/60 bg-emerald-signal/10 px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-bright"
                >
                  Prep Round 2 Fresh Scatter
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReshuffle()}
                  className="touch-target inline-flex items-center gap-1.5 border border-ink bg-carbon px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:bg-ink hover:text-obsidian"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  Reshuffle Fresh Round 2 Loop
                </button>
              )}
              {intermission?.stagedLoopReady && (
                <span className="border border-emerald-signal bg-emerald-signal/15 px-2.5 py-1.5 font-mono text-[10px] font-bold uppercase text-emerald-bright">
                  ROUND 2 LOOP: STAGED ({intermission.stagedSurvivorCount ?? gameState.aliveCount} SURVIVORS)
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm('Open doors and dispatch Round 2 NOW? Staged contracts unlock immediately!')) return;
                void callIntermission({ action: 'END', closePassDeskOnEnd: false });
              }}
              className="touch-target inline-flex items-center gap-2 bg-emerald-signal px-5 py-2.5 font-mono text-xs font-bold uppercase tracking-[0.14em] text-obsidian hover:bg-emerald-bright"
            >
              <Play className="h-4 w-4" />
              Start Round 2 Dispatch
            </button>
          </div>
        </div>
      )}

      {startModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5">
          <div className="w-full max-w-sm border border-amber-signal bg-graphite p-5">
            <h3 className="font-mono text-sm font-bold uppercase tracking-[0.16em] text-amber-bright">
              Enter Safe House Intermission
            </h3>
            <p className="mt-1 text-xs text-muted">
              Freezes all tags, Red/Safe Zones, Yellow Zones, and 5-min timers. Shows dark tungsten auditorium backdrop on /display.
            </p>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {([35, 45, 55] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDurationMin(m)}
                  className={cn(
                    'border py-2 font-mono text-xs font-bold',
                    durationMin === m
                      ? 'border-amber-signal bg-amber-signal text-obsidian'
                      : 'border-hairline bg-obsidian text-titanium'
                  )}
                >
                  {m}m
                </button>
              ))}
            </div>
            <label className="mt-3 flex items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={openPassDesk}
                onChange={(e) => setOpenPassDesk(e.target.checked)}
              />
              Auto-open Food &amp; Jamming Pass Desk
            </label>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void callIntermission({ action: 'START', durationMinutes: durationMin, openPassDesk })
                }
                className="touch-target flex-1 bg-amber-signal font-mono text-xs font-bold uppercase text-obsidian"
              >
                Start Intermission
              </button>
              <button
                type="button"
                onClick={() => setStartModalOpen(false)}
                className="touch-target border border-hairline px-4 font-mono text-[10px] uppercase text-titanium"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
