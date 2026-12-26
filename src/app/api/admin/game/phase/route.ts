import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminPhaseSchema } from '@/lib/validation';
import {
  addPublicEvent,
  getOrInitGameState,
  recomputeAndUpdatePublicState,
  syncAllPlayersPrivate,
  writeAuditLog,
} from '@/lib/server-game';
import {
  freezeYellowTimersOnPause,
  resumeYellowTimersFromPause,
} from '@/lib/yellow-zone-service';
import {
  freezeAllLivenessTimers,
  resumeAllLivenessTimers,
} from '@/lib/liveness-watchdog';
import type { GamePhase } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminPhaseSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid phase command.' },
      { status: 400 }
    );
  }

  const { action, durationMinutes, endTimestampMs } = parsed.data;
  const nowMs = Date.now();
  const state = await getOrInitGameState();

  try {
    let nextPhase: GamePhase = state.phase;
    let previousPhase: GamePhase | null = state.previousPhase;
    let phaseEndsAtMs: number | null = state.phaseEndsAtMs;
    let phaseStartedAtMs = nowMs;
    let publicMessage: string | null = null;
    let publicType: 'PHASE_CHANGE' | 'GAME_OVER' = 'PHASE_CHANGE';

    switch (action) {
      case 'HEAD_START':
        nextPhase = 'HEAD_START';
        phaseEndsAtMs = nowMs + (durationMinutes ?? 10) * 60 * 1000;
        publicMessage = `HEAD START ACTIVE — Disperse to outdoor sectors (${durationMinutes ?? 10}m).`;
        break;
      case 'OPEN_HUNT':
        nextPhase = 'OPEN_HUNT';
        phaseEndsAtMs =
          durationMinutes !== undefined
            ? nowMs + durationMinutes * 60 * 1000
            : state.phase === 'HEAD_START'
              ? nowMs + 180 * 60 * 1000
              : state.phaseEndsAtMs;
        publicMessage = 'OPEN HUNT IS LIVE — Target contracts unlocked. Stay outside Safe Zones.';
        break;
      case 'SHRINKING_ZONE':
        nextPhase = 'SHRINKING_ZONE';
        phaseEndsAtMs =
          durationMinutes !== undefined
            ? nowMs + durationMinutes * 60 * 1000
            : state.phaseEndsAtMs;
        publicMessage = 'SHRINKING PERIMETER — Outer sectors are closing toward the Central Hub.';
        break;
      case 'FINALE_1V1':
        nextPhase = 'FINALE_1V1';
        phaseEndsAtMs =
          durationMinutes !== undefined ? nowMs + durationMinutes * 60 * 1000 : null;
        publicMessage = 'FINAL 1v1 SHOWDOWN — Converge on the Main Ground Hub.';
        break;
      case 'PAUSE':
        if (state.phase === 'PAUSED') {
          return NextResponse.json({ error: 'Game is already paused.' }, { status: 409 });
        }
        previousPhase = state.phase;
        nextPhase = 'PAUSED';
        phaseEndsAtMs = state.phaseEndsAtMs;
        publicMessage = 'HOLD — Coordinators have paused all eliminations temporarily.';
        break;
      case 'RESUME':
        if (state.phase !== 'PAUSED') {
          return NextResponse.json({ error: 'Game is not currently paused.' }, { status: 409 });
        }
        nextPhase = state.previousPhase || 'OPEN_HUNT';
        previousPhase = null;
        phaseEndsAtMs =
          durationMinutes !== undefined
            ? nowMs + durationMinutes * 60 * 1000
            : state.phaseEndsAtMs;
        publicMessage = `ROUND RESUMED — Returning to ${nextPhase.replace('_', ' ')}.`;
        break;
      case 'END':
        nextPhase = 'ENDED';
        phaseEndsAtMs = null;
        publicType = 'GAME_OVER';
        publicMessage = 'ROUND ENDED — Final standings and Champion locked.';
        break;
      case 'RESET_TO_LOBBY':
        nextPhase = 'LOBBY';
        previousPhase = null;
        phaseEndsAtMs = null;
        publicMessage = 'Round reset to standby lobby.';
        break;
      case 'UPDATE_TIMER':
        phaseStartedAtMs = state.phaseStartedAtMs;
        if (endTimestampMs !== undefined) {
          phaseEndsAtMs = endTimestampMs;
        } else if (durationMinutes !== undefined) {
          phaseEndsAtMs = durationMinutes > 0 ? nowMs + durationMinutes * 60 * 1000 : null;
        }
        break;
    }

    const updatedState = await recomputeAndUpdatePublicState({
      phase: nextPhase,
      previousPhase,
      phaseStartedAtMs,
      phaseEndsAtMs,
      ...(nextPhase === 'OPEN_HUNT' && !state.gameStartedAtMs ? { gameStartedAtMs: nowMs } : {}),
      ...(nextPhase === 'ENDED' ? { gameEndedAtMs: nowMs } : {}),
    });

    if (publicMessage) {
      await addPublicEvent(
        {
          type: publicType,
          message: publicMessage,
          attributionState: updatedState.attributionMode,
        },
        nowMs
      );
    }

    // Re-sync player private views when ending or returning to lobby
    if (nextPhase === 'ENDED' || nextPhase === 'LOBBY') {
      await syncAllPlayersPrivate(updatedState);
    }

    if (action === 'PAUSE') {
      await Promise.all([
        freezeYellowTimersOnPause(nowMs).catch(() => undefined),
        freezeAllLivenessTimers(nowMs).catch(() => undefined),
      ]);
    } else if (action === 'RESUME') {
      await Promise.all([
        resumeYellowTimersFromPause(nowMs).catch(() => undefined),
        resumeAllLivenessTimers(nowMs).catch(() => undefined),
      ]);
    }

    await writeAuditLog({
      action: `PHASE_${action}`,
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        fromPhase: state.phase,
        toPhase: nextPhase,
        phaseEndsAtMs,
      },
    });

    return NextResponse.json({
      ok: true,
      gameState: updatedState,
    });
  } catch (err) {
    console.error('[api/admin/game/phase]', err);
    return NextResponse.json({ error: 'Failed to update phase.' }, { status: 500 });
  }
}
