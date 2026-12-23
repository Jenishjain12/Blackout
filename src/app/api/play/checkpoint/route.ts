import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { checkpointRequestSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import {
  verifyRotatingCheckpointPin,
  verifyRotatingCheckpointQr,
} from '@/lib/checkpoint-hmac';
import { DEFAULT_PIN_ROTATION_SECONDS } from '@/lib/constants';
import { redactForLog } from '@/lib/env';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';
import type { CheckpointDoc, GameStatePublic, PlayerAdminDoc, WaveDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  if (auth.player.isRestricted) {
    return NextResponse.json(
      {
        error:
          'You are currently RESTRICTED due to a Red Zone violation. Exit the zone and request Marshal release.',
        code: 'PLAYER_RESTRICTED',
      },
      { status: 403 }
    );
  }

  if (auth.player.safeZoneExemptUntilMs && auth.player.safeZoneExemptUntilMs > Date.now()) {
    return NextResponse.json(
      {
        error:
          'Checkpoint actions are paused while your temporary Safe Zone exemption is active.',
        code: 'EXEMPT_CANNOT_TAG',
      },
      { status: 403 }
    );
  }

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = checkpointRequestSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid checkpoint scan.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const limitRes = await checkFirestoreRateLimit({
    routeKey: 'play_checkpoint_uid',
    identity: auth.user.uid,
    limit: 8,
    windowMs: 60 * 1000,
    nowMs,
  });
  if (!limitRes.allowed) {
    return rateLimit429Response(
      `Too many checkpoint scans. Retry in ${limitRes.retryAfterSeconds}s.`,
      limitRes.retryAfterSeconds
    );
  }

  const qr = parseQrPayload(parsed.data.checkpointToken);
  if (qr.kind !== 'CHECKPOINT' && qr.kind !== 'CHECKPOINT_ROTATING' && qr.kind !== 'UNKNOWN') {
    return NextResponse.json(
      { error: describeWrongQrError('CHECKPOINT', qr.kind) },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const player = auth.player;

  if (player.status !== 'ALIVE') {
    return NextResponse.json(
      { error: 'Only active players inside the loop need to check in at checkpoints.' },
      { status: 403 }
    );
  }

  try {
    const gsSnap = await gameStateRef().get();
    const gameState = gsSnap.data() as GameStatePublic;
    const activeWaveSummary = gameState.activeWave;
    const rotationSeconds =
      activeWaveSummary?.pinRotationSeconds !== undefined
        ? activeWaveSummary.pinRotationSeconds
        : DEFAULT_PIN_ROTATION_SECONDS;

    let checkpoint: CheckpointDoc | null = null;
    let verifiedViaRotatingQr = false;

    // Path A: Signed rotating kiosk QR (`BLK:CHK:{checkpointId}:{bucket}:{truncatedHmac}`)
    if (qr.kind === 'CHECKPOINT_ROTATING' && qr.checkpointId && qr.bucket !== undefined && qr.hmac) {
      const chkSnap = await db.collection('checkpoints').doc(qr.checkpointId).get();
      if (!chkSnap.exists) {
        return NextResponse.json(
          { error: 'Unknown outdoor Checkpoint station.' },
          { status: 404 }
        );
      }
      checkpoint = chkSnap.data() as CheckpointDoc;

      const waveIdForHmac =
        activeWaveSummary?.status === 'ACTIVE' ? activeWaveSummary.waveId : 'STANDBY';
      const check = verifyRotatingCheckpointQr({
        tokenCheckpointId: qr.checkpointId,
        tokenBucket: qr.bucket,
        tokenHmac: qr.hmac,
        expectedCheckpointId: checkpoint.checkpointId,
        waveId: waveIdForHmac,
        nowMs,
        rotationSeconds: rotationSeconds >= 60 ? rotationSeconds : DEFAULT_PIN_ROTATION_SECONDS,
      });

      if (!check.valid) {
        return NextResponse.json(
          {
            error:
              'Checkpoint code expired — scan the live station or ask the Marshal for the current PIN.',
            code: 'CHECKPOINT_CODE_EXPIRED',
          },
          { status: 400 }
        );
      }
      verifiedViaRotatingQr = true;
    } else {
      // Path B: Static printed outdoor Checkpoint QR poster
      const chkSnap = await db
        .collection('checkpoints')
        .where('qrToken', '==', qr.token)
        .limit(1)
        .get();
      if (chkSnap.empty) {
        return NextResponse.json(
          { error: 'Unknown outdoor Checkpoint QR. Scan an official A4 BLACKOUT checkpoint poster.' },
          { status: 404 }
        );
      }
      checkpoint = chkSnap.docs[0].data() as CheckpointDoc;
    }

    if (!checkpoint.active) {
      return NextResponse.json(
        { error: 'This checkpoint poster is currently inactive.' },
        { status: 409 }
      );
    }

    let waveCheckedIn = false;
    let waveNumber = player.lastCheckInWaveNumber;

    if (activeWaveSummary && activeWaveSummary.status === 'ACTIVE') {
      const needsPin =
        !verifiedViaRotatingQr &&
        (activeWaveSummary.verificationMode === 'PIN_REQUIRED' ||
          activeWaveSummary.requireRotatingCode) &&
        rotationSeconds !== 0;

      if (needsPin) {
        const supplied = (parsed.data.waveCode || '').trim().toUpperCase();
        if (!supplied) {
          return NextResponse.json(
            {
              error:
                'Enter the 4-character rotating wave PIN shown on the live checkpoint station or held by the Marshal.',
              code: 'WAVE_CODE_REQUIRED',
            },
            { status: 400 }
          );
        }
        const pinCheck = verifyRotatingCheckpointPin({
          suppliedPin: supplied,
          waveId: activeWaveSummary.waveId,
          checkpointId: checkpoint.checkpointId,
          nowMs,
          rotationSeconds: rotationSeconds >= 60 ? rotationSeconds : DEFAULT_PIN_ROTATION_SECONDS,
        });
        if (!pinCheck.valid) {
          return NextResponse.json(
            {
              error:
                'Checkpoint code expired — scan the live station or ask the Marshal for the current PIN.',
              code: 'CHECKPOINT_CODE_EXPIRED',
            },
            { status: 400 }
          );
        }
      }

      const waveRef = db.collection('waves').doc(activeWaveSummary.waveId);
      const txWaveRes = await db.runTransaction(async (tx) => {
        const wSnap = await tx.get(waveRef);
        if (!wSnap.exists) return null;
        const wave = wSnap.data() as WaveDoc;
        if (wave.status !== 'ACTIVE') return null;

        const alreadyChecked = wave.checkedInPlayerIds.includes(player.playerId);
        const nextChecked = alreadyChecked
          ? wave.checkedInPlayerIds
          : [...wave.checkedInPlayerIds, player.playerId];

        tx.update(waveRef, { checkedInPlayerIds: nextChecked });
        tx.set(
          gameStateRef(),
          {
            activeWave: {
              ...activeWaveSummary,
              checkedInCount: nextChecked.length,
            },
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        return { waveNumber: wave.waveNumber };
      });

      if (txWaveRes) {
        waveCheckedIn = true;
        waveNumber = txWaveRes.waveNumber;
      }
    }

    // Reset consecutive missed waves, clear exposure ping on self AND hunter's view
    const playerRef = db.collection('players_admin').doc(player.playerId);
    const batch = db.batch();
    batch.update(playerRef, {
      lastSectorId: checkpoint.sectorId,
      lastCheckInWaveNumber: waveNumber,
      consecutiveMissedWaves: 0,
      autoDqPending: false,
      isPingExposed: false,
      exposedAtMs: null,
      updatedAtMs: nowMs,
    });
    batch.set(
      db.collection('players_private').doc(uid),
      {
        currentSectorId: checkpoint.sectorId,
        currentSectorName: checkpoint.sectorName,
        lastCheckInWaveNumber: waveNumber,
        isSelfPingExposed: false,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    if (player.isPingExposed && player.hunterId) {
      const hSnap = await db.collection('players_admin').doc(player.hunterId).get();
      if (hSnap.exists) {
        const hunter = hSnap.data() as PlayerAdminDoc;
        if (hunter.uid) {
          const hPrivRef = db.collection('players_private').doc(hunter.uid);
          const hPrivSnap = await hPrivRef.get();
          if (hPrivSnap.exists && hPrivSnap.data()?.target) {
            batch.update(hPrivRef, {
              'target.lastKnownPing': null,
              updatedAtMs: nowMs,
            });
          }
        }
      }
    }

    await batch.commit();

    await writeAuditLog({
      action: waveCheckedIn ? 'WAVE_CHECKPOINT_CHECKIN' : 'SECTOR_CHECKPOINT_SCAN',
      actorRole: 'PLAYER',
      actorId: uid,
      actorLabel: player.displayName,
      subjectPlayerId: player.playerId,
      metadata: {
        checkpointId: checkpoint.checkpointId,
        sectorId: checkpoint.sectorId,
        sectorName: checkpoint.sectorName,
        waveNumber: waveCheckedIn ? waveNumber : null,
        verifiedViaRotatingQr,
      },
    });

    return NextResponse.json({
      ok: true,
      sectorId: checkpoint.sectorId,
      sectorName: checkpoint.sectorName,
      waveCheckedIn,
      waveNumber: waveCheckedIn ? waveNumber : null,
      clearedExposure: player.isPingExposed,
      message: waveCheckedIn
        ? `Wave ${waveNumber} verified at ${checkpoint.sectorName}. Signal concealed.`
        : `Sector updated to ${checkpoint.sectorName}.`,
    });
  } catch (err) {
    console.error('[api/play/checkpoint]', redactForLog(err));
    return NextResponse.json(
      { error: 'Failed to verify checkpoint scan. Please retry.' },
      { status: 500 }
    );
  }
}
