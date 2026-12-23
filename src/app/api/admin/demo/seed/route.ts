import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { DEMO_PERSONAS } from '@/lib/constants';
import {
  buildClosedLoop,
  formatPublicCode,
  generateBackupCode,
  generateJoinCode,
  generateQrToken,
  hashBackupCode,
} from '@/lib/game-engine';
import {
  addPublicEvent,
  ensureDefaultSectorsAndCheckpoints,
  getNextBadgeNumber,
  recomputeAndUpdatePublicState,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Committee Demo Simulator: Seeds 16 realistic SKIT student personas flagged `isDemo: true`,
 * assigns them to outdoor sectors, builds a verified closed Hamiltonian loop, and starts OPEN_HUNT.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json(
      { error: 'Demo mode is disabled in production (ALLOW_DEMO_MODE=false).' },
      { status: 403 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();

  try {
    const sectors = await ensureDefaultSectorsAndCheckpoints();
    const existingSnap = await db.collection('players_admin').get();

    // Remove previous demo records first to keep idempotent
    const demoDeleteBatch = db.batch();
    const existingJoinCodes = new Set<string>();
    const existingBackupCodes = new Set<string>();
    for (const d of existingSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      if (p.isDemo) {
        demoDeleteBatch.delete(d.ref);
        if (p.uid) demoDeleteBatch.delete(db.collection('players_private').doc(p.uid));
      } else {
        existingJoinCodes.add(p.joinCode);
        existingBackupCodes.add(p.backupCode);
      }
    }
    await demoDeleteBatch.commit();

    const startBadge = await getNextBadgeNumber();
    const createdPlayers: PlayerAdminDoc[] = [];

    for (let i = 0; i < DEMO_PERSONAS.length; i++) {
      const persona = DEMO_PERSONAS[i];
      const joinCode = generateJoinCode(existingJoinCodes);
      existingJoinCodes.add(joinCode);
      const backupCode = generateBackupCode(existingBackupCodes);
      existingBackupCodes.add(backupCode);

      const ref = db.collection('players_admin').doc();
      const sector = sectors[i % sectors.length];
      createdPlayers.push({
        playerId: ref.id,
        badgeNumber: startBadge + i,
        publicCode: formatPublicCode(startBadge + i),
        badgeVersion: 1,
        revokedTokenHashes: [],
        deviceResetCount: 0,
        ineligibleForTopHunter: false,
        consecutiveMissedWaves: 0,
        autoDqPending: false,
        uid: null,
        displayName: persona.displayName,
        rollOrRegNo: persona.rollOrRegNo,
        branch: persona.branch,
        year: persona.year,
        joinCode,
        status: 'ALIVE',
        rulesAcceptedAtMs: nowMs,
        qrToken: generateQrToken(),
        backupCode,
        backupCodeHash: hashBackupCode(backupCode),
        targetId: null,
        hunterId: null,
        tagsCount: 0,
        lastTagAtMs: null,
        lastSectorId: sector?.id ?? null,
        lastCheckInWaveNumber: 0,
        isPingExposed: false,
        exposedAtMs: null,
        checkedInAtMs: nowMs,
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
        isDemo: true,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      });
    }

    const loop = buildClosedLoop(createdPlayers.map((p) => p.playerId));
    const loopMap = new Map(loop.map((a) => [a.playerId, a]));

    const batch = db.batch();
    for (const p of createdPlayers) {
      const assign = loopMap.get(p.playerId)!;
      batch.set(db.collection('players_admin').doc(p.playerId), {
        ...p,
        targetId: assign.targetId,
        hunterId: assign.hunterId,
      });
    }
    await batch.commit();

    const updatedState = await recomputeAndUpdatePublicState({
      phase: 'OPEN_HUNT',
      previousPhase: null,
      phaseStartedAtMs: nowMs,
      phaseEndsAtMs: nowMs + 180 * 60 * 1000,
      gameStartedAtMs: nowMs,
      gameEndedAtMs: null,
      winnerPlayerId: null,
      winnerDisplayName: null,
      activeWave: null,
      showLeaderboardNames: true,
      postGameRevealUnlocked: false,
    });

    await addPublicEvent(
      {
        type: 'PHASE_CHANGE',
        message: 'DEMO SIMULATION LIVE — 16 operatives armed inside a verified closed loop.',
        attributionState: updatedState.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'DEMO_SEEDED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { count: createdPlayers.length },
    });

    return NextResponse.json({
      ok: true,
      seededCount: createdPlayers.length,
      message: 'Seeded 16 demo players and launched OPEN HUNT. Open /display in a new tab to preview!',
    });
  } catch (err) {
    console.error('[api/admin/demo/seed]', err);
    return NextResponse.json({ error: 'Failed to seed demo simulation.' }, { status: 500 });
  }
}
