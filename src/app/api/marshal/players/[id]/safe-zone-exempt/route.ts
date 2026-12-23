import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { safeZoneExemptSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Grants a short emergency/washroom Safe Zone exemption (5/10/15m).
 * While active, player is skipped by auto-elimination AND blocked from tagging!
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const nowMs = Date.now();
  const limitRes = await checkFirestoreRateLimit({
    routeKey: 'marshal_sz_exempt',
    identity: auth.actorId,
    limit: 20,
    windowMs: 60_000,
    nowMs,
  });
  if (!limitRes.allowed) {
    return rateLimit429Response(
      `Too many exemption requests — retry in ${limitRes.retryAfterSeconds}s.`,
      limitRes.retryAfterSeconds
    );
  }

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = safeZoneExemptSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid exemption payload.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const db = getAdminDb();
  const pRef = db.collection('players_admin').doc(id);
  const pSnap = await pRef.get();
  if (!pSnap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }
  const player = pSnap.data() as PlayerAdminDoc;
  const exemptUntilMs = nowMs + parsed.data.durationMinutes * 60 * 1000;

  const batch = db.batch();
  batch.set(
    pRef,
    {
      safeZoneExemptUntilMs: exemptUntilMs,
      safeZoneExemptReason: parsed.data.reason,
      safeZoneExemptGrantedBy: auth.actorLabel,
      consecutiveSafeZoneViolationHits: 0,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  if (player.uid) {
    batch.set(
      db.collection('players_private').doc(player.uid),
      {
        safeZoneExemptUntilMs: exemptUntilMs,
        safeZoneExemptReason: parsed.data.reason,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
  }
  await batch.commit();

  await writeAuditLog({
    action: 'SAFE_ZONE_EXEMPTION_GRANTED',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: id,
    metadata: {
      durationMinutes: parsed.data.durationMinutes,
      reason: parsed.data.reason,
      note: parsed.data.note || null,
      exemptUntilMs,
    },
  });

  return NextResponse.json({
    ok: true,
    exemptUntilMs,
    message: `Granted ${parsed.data.durationMinutes}m Safe Zone exemption (${parsed.data.reason}) to ${player.displayName}. Tagging paused during break.`,
  });
}
