import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { marshalResetDeviceSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';
import type { AnomalyAlertDoc, PlayerAdminDoc } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = marshalResetDeviceSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid player ID.' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('players_admin').doc(parsed.data.playerId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  const player = snap.data() as PlayerAdminDoc;
  const oldUid = player.uid;
  const nextResetCount = (player.deviceResetCount ?? 0) + 1;
  const nowMs = Date.now();

  const batch = db.batch();
  batch.update(ref, {
    uid: null,
    activeSessionHash: null,
    sessionIssuedAtMs: null,
    deviceResetCount: nextResetCount,
    updatedAtMs: nowMs,
  });
  if (oldUid) {
    batch.delete(db.collection('players_private').doc(oldUid));
  }

  // Flag EXCESSIVE_DEVICE_RESETS anomaly if player hits >= 2 unlinks
  if (nextResetCount >= 2) {
    const alertRef = db.collection('anomaly_alerts').doc();
    batch.set(alertRef, {
      id: alertRef.id,
      type: 'EXCESSIVE_DEVICE_RESETS',
      severity: 'MEDIUM',
      status: 'OPEN',
      summary: `${player.displayName} has had ${nextResetCount} device resets.`,
      playerIds: [player.playerId],
      playerNames: [player.displayName],
      metadata: { deviceResetCount: nextResetCount, reason: parsed.data.reason || null },
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    } satisfies AnomalyAlertDoc);
  }

  await batch.commit();

  await writeAuditLog({
    action: 'DEVICE_BINDING_RESET',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    subjectPlayerId: player.playerId,
    metadata: {
      playerName: player.displayName,
      deviceResetCount: nextResetCount,
      reason: parsed.data.reason || null,
    },
  });

  return NextResponse.json({
    ok: true,
    message: `${player.displayName} unlinked (reset #${nextResetCount}). Previous device session revoked immediately.`,
  });
}
