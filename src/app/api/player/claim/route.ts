import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { claimBadgeSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import {
  composePlayerPrivateDoc,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = claimBadgeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid claim code.' },
      { status: 400 }
    );
  }

  // Accept either a raw 6-char join code OR a scanned BLK:CLAIM:... QR string
  let joinCode = parsed.data.joinCode.trim().toUpperCase();
  if (joinCode.includes(':')) {
    const qr = parseQrPayload(joinCode);
    if (qr.kind !== 'CLAIM') {
      return NextResponse.json(
        { error: describeWrongQrError('CLAIM', qr.kind) },
        { status: 400 }
      );
    }
    joinCode = qr.token.toUpperCase();
  }

  if (!/^[A-Z0-9]{6}$/.test(joinCode)) {
    return NextResponse.json(
      { error: 'Enter your 6-character badge claim code (printed on the front of your lanyard).' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const nowMs = Date.now();

  try {
    const gameState = await getOrInitGameState();
    const sectorMap = await getSectorMap();

    const snap = await db
      .collection('players_admin')
      .where('joinCode', '==', joinCode)
      .limit(1)
      .get();

    if (snap.empty) {
      return NextResponse.json(
        { error: 'Badge claim code not found. Double-check the 6 characters on your lanyard.' },
        { status: 404 }
      );
    }

    const docRef = snap.docs[0].ref;
    const txRes = await db.runTransaction(async (tx) => {
      const playerSnap = await tx.get(docRef);
      const player = playerSnap.data() as PlayerAdminDoc;

      if (player.uid && player.uid !== uid) {
        return {
          ok: false as const,
          status: 409,
          error:
            'This badge is already linked to another device. Ask a volunteer marshal at the desk to reset your device binding.',
        };
      }

      // Check if this UID is already linked to a different player
      const existingByUid = await tx.get(
        db.collection('players_admin').where('uid', '==', uid).limit(1)
      );
      if (!existingByUid.empty && existingByUid.docs[0].id !== player.playerId) {
        const other = existingByUid.docs[0].data() as PlayerAdminDoc;
        return {
          ok: false as const,
          status: 409,
          error: `This browser session is already linked to ${other.displayName}. Use a different device or ask a marshal to reset.`,
        };
      }

      // Read target BEFORE any writes (Firestore transaction invariant)
      let target: PlayerAdminDoc | null = null;
      if (player.targetId) {
        const tSnap = await tx.get(db.collection('players_admin').doc(player.targetId));
        if (tSnap.exists) target = tSnap.data() as PlayerAdminDoc;
      }

      const nextStatus =
        player.status === 'REGISTERED' ? 'CHECKED_IN' : player.status;

      const updated: PlayerAdminDoc = {
        ...player,
        uid,
        status: nextStatus,
        checkedInAtMs: player.checkedInAtMs ?? nowMs,
        updatedAtMs: nowMs,
      };
      tx.set(docRef, updated);

      const priv = composePlayerPrivateDoc({
        player: updated,
        target,
        hunterNameForReveal: null,
        sectorMap,
        gameState,
        nowMs,
      });
      tx.set(db.collection('players_private').doc(uid), priv);

      return { ok: true as const, player: updated, priv };
    });

    if (!txRes.ok) {
      return NextResponse.json({ error: txRes.error }, { status: txRes.status });
    }

    await writeAuditLog({
      action: 'BADGE_CLAIMED',
      actorRole: 'PLAYER',
      actorId: uid,
      actorLabel: txRes.player.displayName,
      subjectPlayerId: txRes.player.playerId,
      metadata: {
        joinCode,
        reauthenticated: txRes.player.uid === uid,
      },
    });

    return NextResponse.json({
      ok: true,
      player: txRes.priv,
    });
  } catch (err) {
    console.error('[api/player/claim]', err);
    return NextResponse.json(
      { error: 'Unable to claim badge right now. Please try again.' },
      { status: 500 }
    );
  }
}
