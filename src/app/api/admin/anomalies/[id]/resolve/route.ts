import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminAnomalyResolveSchema } from '@/lib/validation';
import { recomputeAndUpdatePublicState, writeAuditLog } from '@/lib/server-game';
import type { AnomalyAlertDoc } from '@/types/game';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminAnomalyResolveSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid anomaly action.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const db = getAdminDb();
  const alertRef = db.collection('anomaly_alerts').doc(id);
  const snap = await alertRef.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Anomaly alert not found.' }, { status: 404 });
  }
  const alert = snap.data() as AnomalyAlertDoc;
  const nowMs = Date.now();
  const actorLabel = auth.user.email || auth.user.uid;

  if (parsed.data.action === 'EXCLUDE_TOP_HUNTER' || parsed.data.action === 'CLEAR_EXCLUSION') {
    const targetPlayerId = parsed.data.playerId || alert.playerIds[0];
    if (!targetPlayerId) {
      return NextResponse.json({ error: 'No player ID associated with this alert.' }, { status: 400 });
    }
    const exclude = parsed.data.action === 'EXCLUDE_TOP_HUNTER';
    await db.collection('players_admin').doc(targetPlayerId).update({
      ineligibleForTopHunter: exclude,
      eligibilityNote: exclude
        ? parsed.data.reviewNote || `Excluded via anomaly ${alert.type}`
        : null,
      updatedAtMs: nowMs,
    });
    await alertRef.update({
      status: exclude ? 'ACTION_TAKEN' : 'REVIEWED_OK',
      reviewedBy: actorLabel,
      reviewNote: parsed.data.reviewNote || (exclude ? 'Excluded from Top Hunter' : 'Eligibility restored'),
      updatedAtMs: nowMs,
    });
    await recomputeAndUpdatePublicState();
    await writeAuditLog({
      action: exclude ? 'PLAYER_EXCLUDED_TOP_HUNTER' : 'PLAYER_TOP_HUNTER_RESTORED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel,
      subjectPlayerId: targetPlayerId,
      metadata: { alertId: id, alertType: alert.type, note: parsed.data.reviewNote || null },
    });
    return NextResponse.json({
      ok: true,
      message: exclude
        ? 'Player excluded from Top Hunter award. Standings recomputed.'
        : 'Player Top Hunter eligibility restored.',
    });
  }

  const nextStatus =
    parsed.data.action === 'MARK_BENIGN' ? 'REVIEWED_OK' : 'ACTION_TAKEN';
  await alertRef.update({
    status: nextStatus,
    reviewedBy: actorLabel,
    reviewNote: parsed.data.reviewNote || null,
    updatedAtMs: nowMs,
  });

  await writeAuditLog({
    action: `ANOMALY_${nextStatus}`,
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel,
    metadata: { alertId: id, alertType: alert.type, note: parsed.data.reviewNote || null },
  });

  return NextResponse.json({
    ok: true,
    message: nextStatus === 'REVIEWED_OK' ? 'Alert marked benign.' : 'Alert marked action taken.',
  });
}
