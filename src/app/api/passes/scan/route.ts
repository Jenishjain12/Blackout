import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPassActorAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { passScanSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import {
  buildPlayerPrivatePassView,
  DEFAULT_PASS_CONFIG,
  hashPassToken,
  planPassRedemption,
} from '@/lib/pass-engine';
import { formatPublicCode, timingSafeEqualStr } from '@/lib/game-engine';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import { getCachedGameState } from '@/lib/server-game';
import type {
  PassConfig,
  PassRedemptionDoc,
  PlayerAdminDoc,
} from '@/types/game';

/**
 * Single-use atomic pass scanner endpoint (`ADMIN` / `MARSHAL` / `DESK`).
 * INVARIANTS:
 *  - Indexed single-doc lookup (`where('passTokenHash', '==', ...).limit(1)`).
 *  - Zero full-collection scans on `players_admin`.
 *  - Zero hot-doc writes to `game_state/current`.
 */
export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPassActorAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, 4 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = passScanSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid scan payload.' },
      { status: 400 }
    );
  }

  const { qrPayloadOrCode, benefit, deskLabel, method, confirmManual } = parsed.data;
  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getCachedGameState();
  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };

  let targetQueryRef: FirebaseFirestore.Query<FirebaseFirestore.DocumentData>;
  let scannedHash: string | null = null;

  if (method === 'QR') {
    const qr = parseQrPayload(qrPayloadOrCode);
    if (qr.kind !== 'PASS') {
      return NextResponse.json(
        {
          error: describeWrongQrError('PASS', qr.kind),
          code: 'WRONG_QR_TYPE',
          scannedKind: qr.kind,
        },
        { status: 400 }
      );
    }
    scannedHash = hashPassToken(qr.token);
    targetQueryRef = db
      .collection('players_admin')
      .where('passTokenHash', '==', scannedHash)
      .limit(1);
  } else {
    if (!confirmManual) {
      return NextResponse.json(
        {
          error: 'Confirm visual ID check before manual pass redemption.',
          code: 'CONFIRM_MANUAL_REQUIRED',
        },
        { status: 400 }
      );
    }
    const code = qrPayloadOrCode.trim().toUpperCase();
    targetQueryRef = db
      .collection('players_admin')
      .where('publicCode', '==', code)
      .limit(1);
  }

  // Run atomic transaction with indexed lookup
  const txResult = await db.runTransaction(async (tx) => {
    const matchSnap = await tx.get(targetQueryRef);

    if (matchSnap.empty) {
      if (method === 'QR' && scannedHash) {
        const revSnap = await tx.get(
          db
            .collection('players_admin')
            .where('revokedPassTokenHashes', 'array-contains', scannedHash)
            .limit(1)
        );
        if (!revSnap.empty) {
          const revPlayer = revSnap.docs[0].data() as PlayerAdminDoc;
          const redRef = db.collection('pass_redemptions').doc();
          const redDoc: PassRedemptionDoc = {
            id: redRef.id,
            playerId: revPlayer.playerId,
            publicCode: revPlayer.publicCode || formatPublicCode(revPlayer.badgeNumber),
            displayName: revPlayer.displayName,
            branch: revPlayer.branch,
            year: revPlayer.year,
            playerStatusAtScan: revPlayer.status,
            benefit,
            result: 'REVOKED_BLOCKED',
            method,
            deskLabel,
            actorId: auth.actorId,
            actorRole: auth.role,
            note: 'Old rotated pass QR scanned',
            redeemedAtMs: nowMs,
            isDemo: Boolean(revPlayer.isDemo),
          };
          tx.set(redRef, redDoc);
          return {
            ok: false as const,
            httpStatus: 400,
            code: 'INVALID_OR_REVOKED_PASS',
            message: 'Old/revoked pass QR — ask player to refresh MY PASS on /play.',
            anomaly: {
              type: 'REVOKED_PASS_SCAN_ATTEMPT' as const,
              playerId: revPlayer.playerId,
              displayName: revPlayer.displayName,
            },
          };
        }
      }
      return {
        ok: false as const,
        httpStatus: 404,
        code: 'INVALID_OR_REVOKED_PASS',
        message: 'Pass not found. Check the QR or BLK-XXX code.',
        anomaly: null,
      };
    }

    const docRef = matchSnap.docs[0].ref;
    const player = matchSnap.docs[0].data() as PlayerAdminDoc;

    // Constant-time hash check for QR mode
    if (method === 'QR' && scannedHash) {
      if (!player.passTokenHash || !timingSafeEqualStr(scannedHash, player.passTokenHash)) {
        return {
          ok: false as const,
          httpStatus: 400,
          code: 'INVALID_OR_REVOKED_PASS',
          message: 'Pass verification failed.',
          anomaly: null,
        };
      }
    }

    const plan = planPassRedemption({
      player,
      requestedBenefit: benefit,
      passConfig,
      actorId: auth.actorId,
      actorRole: auth.role,
      deskLabel,
      method,
      nowMs,
    });

    const publicCode = player.publicCode || formatPublicCode(player.badgeNumber);

    if (!plan.ok) {
      const redRef = db.collection('pass_redemptions').doc();
      const resultKind =
        plan.code === 'ALREADY_REDEEMED'
          ? 'DUPLICATE_BLOCKED'
          : plan.code === 'PLAYER_DISQUALIFIED'
            ? 'DISQUALIFIED_BLOCKED'
            : null;
      if (resultKind) {
        tx.set(redRef, {
          id: redRef.id,
          playerId: player.playerId,
          publicCode,
          displayName: player.displayName,
          branch: player.branch,
          year: player.year,
          playerStatusAtScan: player.status,
          benefit,
          result: resultKind,
          method,
          deskLabel,
          actorId: auth.actorId,
          actorRole: auth.role,
          note: plan.message,
          redeemedAtMs: nowMs,
          isDemo: Boolean(player.isDemo),
        } satisfies PassRedemptionDoc);
      }
      if (plan.code === 'ALREADY_REDEEMED') {
        tx.set(
          docRef,
          {
            passDuplicateAttemptsCount: (player.passDuplicateAttemptsCount ?? 0) + 1,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
      }
      return {
        ok: false as const,
        httpStatus: plan.httpStatus,
        code: plan.code,
        message: plan.message,
        existingRedemption: plan.existingRedemption,
        player: {
          playerId: player.playerId,
          publicCode,
          displayName: player.displayName,
          branch: player.branch,
          year: player.year,
          status: player.status,
        },
        anomaly:
          plan.code === 'ALREADY_REDEEMED'
            ? {
                type: 'DUPLICATE_PASS_SCAN_ATTEMPT' as const,
                playerId: player.playerId,
                displayName: player.displayName,
              }
            : null,
      };
    }

    const updatedPlayer: PlayerAdminDoc = {
      ...player,
      ...(plan.updateRefreshment ? { refreshmentRedemption: plan.refreshmentSlot } : {}),
      ...(plan.updateJamming ? { jammingRedemption: plan.jammingSlot } : {}),
      updatedAtMs: nowMs,
    };

    tx.set(
      docRef,
      {
        ...(plan.updateRefreshment ? { refreshmentRedemption: plan.refreshmentSlot } : {}),
        ...(plan.updateJamming ? { jammingRedemption: plan.jammingSlot } : {}),
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    if (player.uid) {
      tx.set(
        db.collection('players_private').doc(player.uid),
        {
          pass: buildPlayerPrivatePassView({ player: updatedPlayer, passConfig }),
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }

    const redRef = db.collection('pass_redemptions').doc();
    tx.set(redRef, {
      id: redRef.id,
      playerId: player.playerId,
      publicCode,
      displayName: player.displayName,
      branch: player.branch,
      year: player.year,
      playerStatusAtScan: player.status,
      benefit: plan.benefitRecorded,
      result: 'REDEEMED',
      method,
      deskLabel,
      actorId: auth.actorId,
      actorRole: auth.role,
      note: null,
      redeemedAtMs: nowMs,
      isDemo: Boolean(player.isDemo),
    } satisfies PassRedemptionDoc);

    return {
      ok: true as const,
      benefit: plan.benefitRecorded,
      redeemedAtMs: nowMs,
      deskLabel,
      warning:
        player.status === 'REGISTERED'
          ? 'Player has not checked in yet — confirm identity before issuing.'
          : null,
      player: {
        playerId: player.playerId,
        publicCode,
        displayName: player.displayName,
        branch: player.branch,
        year: player.year,
        status: player.status,
      },
    };
  });

  if (!txResult.ok) {
    if (txResult.anomaly) {
      await recordAnomalyAlert(
        {
          type: txResult.anomaly.type,
          severity: txResult.anomaly.type === 'REVOKED_PASS_SCAN_ATTEMPT' ? 'HIGH' : 'MEDIUM',
          summary: `${txResult.anomaly.displayName}: ${txResult.message}`,
          playerIds: [txResult.anomaly.playerId],
          playerNames: [txResult.anomaly.displayName],
          metadata: { benefit, deskLabel, actorRole: auth.role },
        },
        nowMs
      ).catch(() => undefined);
    }
    return NextResponse.json(
      {
        error: txResult.message,
        code: txResult.code,
        existingRedemption: 'existingRedemption' in txResult ? txResult.existingRedemption : undefined,
        player: 'player' in txResult ? txResult.player : undefined,
      },
      { status: txResult.httpStatus }
    );
  }

  return NextResponse.json(txResult);
}
