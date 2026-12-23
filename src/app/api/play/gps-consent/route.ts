import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { gpsConsentSchema } from '@/lib/validation';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = gpsConsentSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'GPS consent required.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const db = getAdminDb();
  await Promise.all([
    db.collection('players_admin').doc(auth.player.playerId).set(
      { gpsConsentAcceptedAtMs: nowMs, updatedAtMs: nowMs },
      { merge: true }
    ),
    db.collection('players_private').doc(auth.user.uid).set(
      { gpsConsentAccepted: true, updatedAtMs: nowMs },
      { merge: true }
    ),
  ]);

  return NextResponse.json({ ok: true, acceptedAtMs: nowMs });
}
