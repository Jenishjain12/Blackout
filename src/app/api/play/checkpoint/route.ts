import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { checkpointRequestSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import { timingSafeEqualStr } from '@/lib/game-engine';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';
import type { CheckpointDoc, GameStatePublic, PlayerAdminDoc, WaveDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = checkpointRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid checkpoint scan.' },
      { status: 400 }
    );
  }

  const qr = parseQrPayload(parsed.data.checkpointToken);
  if (qr.kind !== 'CHECKPOINT' && qr.kind !== 'UNKNOWN') {
    return NextResponse.json(
      { error: describeWrongQrError('CHECKPOINT', qr.kind) },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const nowMs = Date.now();

  try {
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
    const checkpoint = chkSnap.docs[0].data() as CheckpointDoc;
    if (!checkpoint.active) {
      return NextResponse.json(
        { error: 'This checkpoint poster is currently inactive.' },
        { status: 409 }
      );
    }

    const playerSnap = await db
      .collection('players_admin')
      .where('uid', '==', uid)
      .limit(1)
      .get();

    if (playerSnap.empty) {
      return NextResponse.json({ error: 'Player profile not found.' }, { status: 404 });
    }
    const playerRef = playerSnap.docs[0].ref;
    const player = playerSnap.docs[0].data() as PlayerAdminDoc;

    if (player.status !== 'ALIVE') {
      return NextResponse.json(
        { error: 'Only active players inside the loop need to check in at checkpoints.' },
        { status: 403 }
      );
    }

    const gsSnap = await gameStateRef().get();
    const gameState = gsSnap.data() as GameStatePublic;
    const activeWaveSummary = gameState.activeWave;

    let waveCheckedIn = false;
    let waveNumber = player.lastCheckInWaveNumber;

    if (activeWaveSummary && activeWaveSummary.status === 'ACTIVE') {
      // Optional anti-photo rotating code verification
      if (activeWaveSummary.requireRotatingCode) {
        const supplied = (parsed.data.waveCode || '').trim().toUpperCase();
        if (!supplied || !timingSafeEqualStr(supplied, checkpoint.rotatingCode.toUpperCase())) {
          return NextResponse.json(
            {
              error: 'Enter the 4-character rotating wave PIN displayed at this checkpoint poster.',
              code: 'WAVE_CODE_REQUIRED',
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
        return { waveNumber: wave.waveNumber, alreadyChecked };
      });

      if (txWaveRes) {
        waveCheckedIn = true;
        waveNumber = txWaveRes.waveNumber;
      }
    }

    // Update player sector & clear any active exposure ping on self AND hunter's view
    const batch = db.batch();
    batch.update(playerRef, {
      lastSectorId: checkpoint.sectorId,
      lastCheckInWaveNumber: waveNumber,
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

    // Clear stale ping on hunter's private target card if player was previously exposed
    if (player.isPingExposed && player.hunterId) {
      const hSnap = await db.collection('players_admin').doc(player.hunterId).get();
      if (hSnap.exists) {
        const hunter = hSnap.data() as PlayerAdminDoc;
        if (hunter.uid) {
          const hPrivRef = db.collection('players_private').doc(hunter.uid);
          const hPrivSnap = await hPrivRef.get();
          if (hPrivSnap.exists) {
            const existingTarget = hPrivSnap.data()?.target;
            if (existingTarget) {
              batch.update(hPrivRef, {
                'target.lastKnownPing': null,
                updatedAtMs: nowMs,
              });
            }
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
    console.error('[api/play/checkpoint]', err);
    return NextResponse.json(
      { error: 'Failed to verify checkpoint scan. Please retry.' },
      { status: 500 }
    );
  }
}
