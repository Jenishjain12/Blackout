import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { livenessExemptSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Grants a temporary 5 / 10 / 15-minute phone-swap / dead-battery / dead-zone
 * liveness exemption AND clears active countdowns so swaps happen smoothly.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = livenessExemptSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid exemption payload.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const db = getAdminDb();
  const nowMs = Date.now();
  const exemptUntilMs = nowMs + parsed.data.durationMinutes * 60 * 1000;

  const pRef = db.collection('players_admin').doc(id);
  const pSnap = await pRef.get();
  if (!pSnap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }
  const player = pSnap.data() as PlayerAdminDoc;

  const batch = db.batch();
  batch.set(
    pRef,
    {
      livenessState: 'EXEMPT',
      gpsOffExpiresAtMs: null,
      livenessExemptUntilMs: exemptUntilMs,
      livenessExemptReason: parsed.data.reason,
      livenessExemptGrantedBy: auth.actorLabel,
      pendingLivenessReview: false,
      pendingLivenessReason: null,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  batch.set(
    db.collection('player_locations').doc(id),
    {
      lastSeenAtMs: nowMs,
      gpsOffStartedAtMs: null,
      gpsOffExpiresAtMs: null,
      offlineTimerFrozenRemainingMs: null,
      gpsOffTimerFrozenRemainingMs: null,
    },
    { merge: true }
  );
  if (player.uid) {
    batch.set(
      db.collection('players_private').doc(player.uid),
      {
        liveness: {
          state: 'EXEMPT',
          gpsOffExpiresAtMs: null,
          lastServerSeenAtMs: nowMs,
          exemptUntilMs,
          recoveryMessage: null,
        },
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
  }
  await batch.commit();

  await writeAuditLog({
    action: 'LIVENESS_EXEMPTION_GRANTED',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: id,
    metadata: {
      durationMinutes: parsed.data.durationMinutes,
      reason: parsed.data.reason,
      note: parsed.data.note,
      exemptUntilMs,
    },
  });

  return NextResponse.json({
    ok: true,
    exemptUntilMs,
    message: `Granted ${parsed.data.durationMinutes}m liveness exemption to ${player.displayName}.`,
  });
}
