import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { tagRequestSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import { executeAtomicTag } from '@/lib/tag-transaction';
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

  const parsed = tagRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid tag payload.' },
      { status: 400 }
    );
  }

  let tokenOrCode = parsed.data.tokenOrCode.trim();

  if (parsed.data.method === 'QR') {
    const qr = parseQrPayload(tokenOrCode);
    if (qr.kind !== 'TAG') {
      return NextResponse.json(
        {
          error: describeWrongQrError('TAG', qr.kind),
          code: 'WRONG_QR_TYPE',
        },
        { status: 400 }
      );
    }
    tokenOrCode = qr.token;
  } else {
    if (!/^\d{4}$/.test(tokenOrCode)) {
      return NextResponse.json(
        { error: 'Enter the exact 4-digit backup code from inside your target’s badge flap.' },
        { status: 400 }
      );
    }
  }

  const db = getAdminDb();
  const hunterSnap = await db
    .collection('players_admin')
    .where('uid', '==', auth.user.uid)
    .limit(1)
    .get();

  if (hunterSnap.empty) {
    return NextResponse.json(
      { error: 'Player badge not linked to this device.' },
      { status: 404 }
    );
  }

  const hunter = hunterSnap.docs[0].data() as PlayerAdminDoc;

  try {
    const result = await executeAtomicTag({
      hunterPlayerId: hunter.playerId,
      method: parsed.data.method,
      tokenOrCode,
      sectorId: parsed.data.sectorId ?? null,
      actorRole: 'PLAYER',
      actorId: auth.user.uid,
      actorLabel: hunter.displayName,
      idempotencyKey: parsed.data.idempotencyKey,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.message,
          code: result.code,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        { status: result.httpStatus }
      );
    }

    return NextResponse.json(result);
  } catch (err) {
    console.error('[api/play/tag]', err);
    return NextResponse.json(
      { error: 'Failed to process elimination transaction. Please retry.' },
      { status: 500 }
    );
  }
}
