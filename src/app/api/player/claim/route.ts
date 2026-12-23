import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  generateDeviceSessionToken,
  hashDeviceSessionToken,
  setDeviceSessionCookie,
  verifyFirebaseUser,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import {
  checkFirestoreRateLimit,
  hashClientIp,
  rateLimit429Response,
} from '@/lib/rate-limit';
import { claimBadgeSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import { GENERIC_CLAIM_ERROR_MESSAGE } from '@/lib/constants';
import { isCampusNatRelaxedEnv, redactForLog } from '@/lib/env';
import {
  composePlayerPrivateDoc,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = claimBadgeSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || GENERIC_CLAIM_ERROR_MESSAGE },
      { status: 400 }
    );
  }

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
    return NextResponse.json({ error: GENERIC_CLAIM_ERROR_MESSAGE }, { status: 400 });
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const ipHash = hashClientIp(req);
  const nowMs = Date.now();

  try {
    const gameState = await getOrInitGameState();
    const relaxedIp = Boolean(gameState.campusNatRelaxedIpLimits || isCampusNatRelaxedEnv());

    // Firestore-persisted rate limits (survives serverless cold starts)
    const [uidLimit, ipLimit] = await Promise.all([
      checkFirestoreRateLimit({
        routeKey: 'player_claim_uid',
        identity: uid,
        limit: 5,
        windowMs: 5 * 60 * 1000,
        nowMs,
      }),
      checkFirestoreRateLimit({
        routeKey: 'player_claim_ip',
        identity: ipHash,
        limit: relaxedIp ? 30 : 10,
        windowMs: 5 * 60 * 1000,
        nowMs,
      }),
    ]);

    if (!uidLimit.allowed) {
      return rateLimit429Response(
        `Too many claim attempts. Retry in ${uidLimit.retryAfterSeconds}s.`,
        uidLimit.retryAfterSeconds
      );
    }
    if (!ipLimit.allowed) {
      return rateLimit429Response(
        `Too many claim requests from this network. Retry in ${ipLimit.retryAfterSeconds}s.`,
        ipLimit.retryAfterSeconds
      );
    }

    const sectorMap = await getSectorMap();
    const snap = await db
      .collection('players_admin')
      .where('joinCode', '==', joinCode)
      .limit(1)
      .get();

    // Anti-enumeration: identical generic message for missing or claimed codes
    if (snap.empty) {
      return NextResponse.json({ error: GENERIC_CLAIM_ERROR_MESSAGE }, { status: 400 });
    }

    const docRef = snap.docs[0].ref;
    const rawSessionToken = generateDeviceSessionToken();
    const sessionHash = hashDeviceSessionToken(rawSessionToken);

    const txRes = await db.runTransaction(async (tx) => {
      // ALL READS FIRST (Firestore transaction invariant)
      const playerSnap = await tx.get(docRef);
      const player = playerSnap.data() as PlayerAdminDoc;

      if (player.uid && player.uid !== uid) {
        return {
          ok: false as const,
          status: 400,
          error: GENERIC_CLAIM_ERROR_MESSAGE,
        };
      }

      const existingByUid = await tx.get(
        db.collection('players_admin').where('uid', '==', uid).limit(1)
      );
      if (!existingByUid.empty && existingByUid.docs[0].id !== player.playerId) {
        return {
          ok: false as const,
          status: 409,
          error: 'This browser session is already linked to another badge. Ask a Marshal to reset.',
        };
      }

      let target: PlayerAdminDoc | null = null;
      if (player.targetId) {
        const tSnap = await tx.get(db.collection('players_admin').doc(player.targetId));
        if (tSnap.exists) target = tSnap.data() as PlayerAdminDoc;
      }

      // WRITES
      const nextStatus = player.status === 'REGISTERED' ? 'CHECKED_IN' : player.status;
      const updated: PlayerAdminDoc = {
        ...player,
        uid,
        activeSessionHash: sessionHash,
        sessionIssuedAtMs: nowMs,
        lastIpHash: ipHash,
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
        badgeNumber: txRes.player.badgeNumber,
        ipHash,
      },
    });

    const res = NextResponse.json({
      ok: true,
      player: txRes.priv,
    });
    setDeviceSessionCookie(res, rawSessionToken);
    return res;
  } catch (err) {
    console.error('[api/player/claim]', redactForLog(err));
    return NextResponse.json(
      { error: 'Unable to claim badge right now. Please try again.' },
      { status: 500 }
    );
  }
}
