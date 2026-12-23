import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { acceptRulesSchema } from '@/lib/validation';
import { recomputeAndUpdatePublicState, writeAuditLog } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = acceptRulesSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Rules acceptance required.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const nowMs = Date.now();

  try {
    const snap = await db
      .collection('players_admin')
      .where('uid', '==', uid)
      .limit(1)
      .get();

    if (snap.empty) {
      return NextResponse.json(
        { error: 'Claim your badge first before accepting safety rules.' },
        { status: 404 }
      );
    }

    const docRef = snap.docs[0].ref;
    const player = snap.docs[0].data() as PlayerAdminDoc;

    const batch = db.batch();
    batch.update(docRef, {
      rulesAcceptedAtMs: player.rulesAcceptedAtMs ?? nowMs,
      status: player.status === 'REGISTERED' ? 'CHECKED_IN' : player.status,
      checkedInAtMs: player.checkedInAtMs ?? nowMs,
      updatedAtMs: nowMs,
    });
    batch.set(
      db.collection('players_private').doc(uid),
      { rulesAccepted: true, updatedAtMs: nowMs },
      { merge: true }
    );
    await batch.commit();

    await recomputeAndUpdatePublicState();
    await writeAuditLog({
      action: 'RULES_ACCEPTED',
      actorRole: 'PLAYER',
      actorId: uid,
      actorLabel: player.displayName,
      subjectPlayerId: player.playerId,
      metadata: {},
    });

    return NextResponse.json({ ok: true, rulesAcceptedAtMs: nowMs });
  } catch (err) {
    console.error('[api/player/accept-rules]', err);
    return NextResponse.json(
      { error: 'Failed to record safety rules consent.' },
      { status: 500 }
    );
  }
}
