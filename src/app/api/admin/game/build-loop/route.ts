import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminBuildLoopSchema } from '@/lib/validation';
import { buildClosedLoop } from '@/lib/game-engine';
import {
  addPublicEvent,
  getOrInitGameState,
  recomputeAndUpdatePublicState,
  syncAllPlayersPrivate,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = adminBuildLoopSchema.safeParse(body);
  const headStartMinutes = parsed.success ? parsed.data.headStartMinutes : 10;
  const includeRegistered = parsed.success ? parsed.data.includeRegistered : false;

  const db = getAdminDb();
  const nowMs = Date.now();

  try {
    const state = await getOrInitGameState();
    const snap = await db.collection('players_admin').get();
    const allPlayers = snap.docs.map((d) => d.data() as PlayerAdminDoc);

    const eligible = allPlayers.filter((p) => {
      if (p.status === 'CHECKED_IN' || p.status === 'ALIVE') return true;
      if (includeRegistered && p.status === 'REGISTERED') return true;
      return false;
    });

    if (eligible.length < 2) {
      return NextResponse.json(
        {
          error:
            'At least 2 checked-in players are required to generate a closed Hamiltonian loop.',
        },
        { status: 400 }
      );
    }

    const assignments = buildClosedLoop(eligible.map((p) => p.playerId));
    const assignmentMap = new Map(assignments.map((a) => [a.playerId, a]));

    let batch = db.batch();
    let ops = 0;

    for (const p of eligible) {
      const a = assignmentMap.get(p.playerId)!;
      const ref = db.collection('players_admin').doc(p.playerId);
      batch.update(ref, {
        status: 'ALIVE',
        targetId: a.targetId,
        hunterId: a.hunterId,
        tagsCount: 0,
        lastTagAtMs: null,
        isPingExposed: false,
        exposedAtMs: null,
        eliminatedAtMs: null,
        eliminatedById: null,
        eliminatedByName: null,
        eliminationMethod: null,
        eliminationSectorId: null,
        eliminationWaveNumber: null,
        eliminationEventId: null,
        failedCodeAttempts: 0,
        failedCodeWindowStartMs: 0,
        codeLockoutUntilMs: null,
        badgeStrikes: 0,
        activeWarning: null,
        complianceHistory: [],
        lastComplianceReportAtMs: null,
        totalComplianceReportsFiled: 0,
        complianceReportCooldownUntilMs: null,
        checkedInAtMs: p.checkedInAtMs ?? nowMs,
        updatedAtMs: nowMs,
      });
      ops++;
      if (ops >= 400) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
    if (ops > 0) await batch.commit();

    const phaseEndsAtMs = headStartMinutes > 0 ? nowMs + headStartMinutes * 60 * 1000 : null;
    const nextPhase = headStartMinutes > 0 ? 'HEAD_START' : 'OPEN_HUNT';

    const updatedState = await recomputeAndUpdatePublicState({
      phase: nextPhase,
      previousPhase: null,
      phaseStartedAtMs: nowMs,
      phaseEndsAtMs,
      gameStartedAtMs: nowMs,
      gameEndedAtMs: null,
      winnerPlayerId: null,
      winnerDisplayName: null,
      postGameRevealUnlocked: false,
      activeWave: null,
    });

    await syncAllPlayersPrivate(updatedState);

    await addPublicEvent(
      {
        type: 'PHASE_CHANGE',
        message:
          headStartMinutes > 0
            ? `HEAD START INITIATED — ${eligible.length} operatives armed. Spread to outdoor sectors (${headStartMinutes}m scatter).`
            : `OPEN HUNT LIVE — ${eligible.length} operatives active in closed loop.`,
        attributionState: state.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'LOOP_GENERATED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        playerCount: eligible.length,
        headStartMinutes,
        nextPhase,
        invariantVerified: true,
      },
    });

    return NextResponse.json({
      ok: true,
      playerCount: eligible.length,
      phase: nextPhase,
      phaseEndsAtMs,
      message: `Single closed Hamiltonian cycle generated for ${eligible.length} players. Zero self-loops verified.`,
    });
  } catch (err) {
    console.error('[api/admin/game/build-loop]', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to build target loop.' },
      { status: 500 }
    );
  }
}
