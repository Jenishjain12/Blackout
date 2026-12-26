import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminLateJoinSchema } from '@/lib/validation';
import {
  formatPublicCode,
  generateBackupCode,
  generateJoinCode,
  generateQrToken,
  hashBackupCode,
  planLateJoinSplice,
} from '@/lib/game-engine';
import { createPassTokenBundle } from '@/lib/pass-engine';
import {
  composePlayerPrivateDoc,
  gameStateRef,
  getNextBadgeNumber,
  getSectorMap,
  recomputeAndUpdatePublicState,
  writeAuditLog,
  writePrivatePlayerInTx,
} from '@/lib/server-game';
import type { GameStatePublic, PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminLateJoinSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid late joiner payload.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const sectorMap = await getSectorMap();

  try {
    const existingSnap = await db.collection('players_admin').get();
    const existingJoinCodes = new Set<string>();
    const existingBackupCodes = new Set<string>();
    const alivePlayers: PlayerAdminDoc[] = [];

    for (const d of existingSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      existingJoinCodes.add(p.joinCode);
      existingBackupCodes.add(p.backupCode);
      if (p.status === 'ALIVE' && p.targetId) {
        alivePlayers.push(p);
      }
    }

    const joinCode = generateJoinCode(existingJoinCodes);
    const backupCode = generateBackupCode(existingBackupCodes);
    const badgeNumber = await getNextBadgeNumber();
    const newRef = db.collection('players_admin').doc();

    const shouldSplice = parsed.data.spliceIntoLoop && alivePlayers.length >= 2;

    const txOutcome = await db.runTransaction(async (tx) => {
      const gsSnap = await tx.get(gameStateRef());
      const gameState = gsSnap.data() as GameStatePublic;

      let newDoc: PlayerAdminDoc = {
        playerId: newRef.id,
        badgeNumber,
        publicCode: formatPublicCode(badgeNumber),
        badgeVersion: 1,
        revokedTokenHashes: [],
        deviceResetCount: 0,
        ineligibleForTopHunter: false,
        consecutiveMissedWaves: 0,
        autoDqPending: false,
        uid: null,
        displayName: parsed.data.displayName,
        rollOrRegNo: parsed.data.rollOrRegNo || '',
        branch: parsed.data.branch,
        year: parsed.data.year,
        joinCode,
        status: shouldSplice ? 'ALIVE' : 'CHECKED_IN',
        rulesAcceptedAtMs: null,
        qrToken: generateQrToken(),
        backupCode,
        backupCodeHash: hashBackupCode(backupCode),
        ...createPassTokenBundle(),
        targetId: null,
        hunterId: null,
        tagsCount: 0,
        lastTagAtMs: null,
        lastSectorId: null,
        lastCheckInWaveNumber: gameState.activeWave?.waveNumber ?? 0,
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
        isDemo: false,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };

      let anchorName: string | null = null;
      if (shouldSplice) {
        const pickedAnchor =
          alivePlayers[crypto.randomInt(0, alivePlayers.length)];
        const anchorRef = db.collection('players_admin').doc(pickedAnchor.playerId);
        const anchorSnap = await tx.get(anchorRef);
        const anchor = anchorSnap.data() as PlayerAdminDoc;

        if (anchor.status !== 'ALIVE' || !anchor.targetId) {
          throw new Error('Selected anchor player is no longer ALIVE; please retry splice.');
        }

        const prevTargetRef = db.collection('players_admin').doc(anchor.targetId);
        const prevTargetSnap = await tx.get(prevTargetRef);
        const prevTarget = prevTargetSnap.data() as PlayerAdminDoc;

        const splice = planLateJoinSplice(anchor, newDoc.playerId);
        anchorName = anchor.displayName;

        const updatedAnchor: PlayerAdminDoc = {
          ...anchor,
          targetId: splice.anchorNewTargetId,
          updatedAtMs: nowMs,
        };
        newDoc = {
          ...newDoc,
          hunterId: splice.lateJoinerHunterId,
          targetId: splice.lateJoinerTargetId,
          status: 'ALIVE',
        };
        const updatedPrevTarget: PlayerAdminDoc = {
          ...prevTarget,
          hunterId: splice.previousTargetNewHunterId,
          updatedAtMs: nowMs,
        };

        tx.set(anchorRef, updatedAnchor);
        tx.set(newRef, newDoc);
        tx.set(prevTargetRef, updatedPrevTarget);

        // Update anchor's private target view atomically so they immediately see the spliced target
        if (updatedAnchor.uid) {
          writePrivatePlayerInTx(
            tx,
            composePlayerPrivateDoc({
              player: updatedAnchor,
              target: newDoc,
              hunterNameForReveal: null,
              sectorMap,
              gameState,
              nowMs,
            }),
            updatedAnchor.uid
          );
        }
      } else {
        tx.set(newRef, newDoc);
      }

      return { newDoc, spliced: shouldSplice, anchorName };
    });

    await recomputeAndUpdatePublicState();
    await writeAuditLog({
      action: txOutcome.spliced ? 'LATE_JOIN_SPLICED' : 'PLAYER_ADDED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      subjectPlayerId: txOutcome.newDoc.playerId,
      metadata: {
        displayName: txOutcome.newDoc.displayName,
        joinCode,
        spliced: txOutcome.spliced,
        anchorName: txOutcome.anchorName,
      },
    });

    return NextResponse.json({
      ok: true,
      player: {
        playerId: txOutcome.newDoc.playerId,
        badgeNumber: txOutcome.newDoc.badgeNumber,
        displayName: txOutcome.newDoc.displayName,
        joinCode,
        backupCode,
        status: txOutcome.newDoc.status,
      },
      spliced: txOutcome.spliced,
      message: txOutcome.spliced
        ? `${txOutcome.newDoc.displayName} spliced into the live target loop seamlessly. Join code: ${joinCode}`
        : `${txOutcome.newDoc.displayName} checked in and ready for loop build. Join code: ${joinCode}`,
    });
  } catch (err) {
    console.error('[api/admin/players/late-join]', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to add late joiner.' },
      { status: 500 }
    );
  }
}
