import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyFirebaseUser } from '@/lib/auth';
import { disputeRequestSchema } from '@/lib/validation';
import { DISPUTE_WINDOW_MS } from '@/lib/constants';
import { getSectorMap, writeAuditLog } from '@/lib/server-game';
import type { AuditLogDoc, DisputeDoc, PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = disputeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid dispute details.' },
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
      return NextResponse.json({ error: 'Player profile not found.' }, { status: 404 });
    }

    const player = snap.docs[0].data() as PlayerAdminDoc;
    if (player.status !== 'ELIMINATED' || !player.eliminatedAtMs || !player.eliminatedById) {
      return NextResponse.json(
        { error: 'Disputes can only be filed immediately after an elimination.' },
        { status: 409 }
      );
    }

    if (nowMs - player.eliminatedAtMs > DISPUTE_WINDOW_MS) {
      return NextResponse.json(
        { error: 'The 5-minute self-service dispute window has expired. Contact a Marshal directly.' },
        { status: 409 }
      );
    }

    // Prevent duplicate open disputes for the same elimination event
    const existing = await db
      .collection('disputes')
      .where('reporterPlayerId', '==', player.playerId)
      .where('status', '==', 'OPEN')
      .limit(1)
      .get();
    if (!existing.empty) {
      return NextResponse.json(
        { error: 'You already have an open dispute under coordinator review.' },
        { status: 409 }
      );
    }

    // Look up inheritedTargetId from the audit log entry for this elimination
    let inheritedTargetId: string | null = null;
    if (player.eliminationEventId) {
      const logSnap = await db
        .collection('audit_log')
        .where('publicEventId', '==', player.eliminationEventId)
        .limit(1)
        .get();
      if (!logSnap.empty) {
        const log = logSnap.docs[0].data() as AuditLogDoc;
        inheritedTargetId =
          typeof log.metadata?.inheritedTargetId === 'string'
            ? log.metadata.inheritedTargetId
            : null;
      }
    }

    const sectorMap = await getSectorMap();
    const sectorName = player.eliminationSectorId
      ? sectorMap.get(player.eliminationSectorId)?.name ?? null
      : null;

    const disputeRef = db.collection('disputes').doc();
    const dispute: DisputeDoc = {
      disputeId: disputeRef.id,
      eliminationEventId: player.eliminationEventId || '',
      reporterPlayerId: player.playerId,
      reporterName: player.displayName,
      hunterPlayerId: player.eliminatedById,
      hunterName: player.eliminatedByName || 'Unknown',
      inheritedTargetId,
      sectorName,
      reason: parsed.data.reason,
      note: parsed.data.note,
      status: 'OPEN',
      resolvedBy: null,
      resolutionNote: null,
      createdAtMs: nowMs,
      resolvedAtMs: null,
    };

    const batch = db.batch();
    batch.set(disputeRef, dispute);
    batch.set(
      db.collection('players_private').doc(uid),
      { activeDisputeId: dispute.disputeId, updatedAtMs: nowMs },
      { merge: true }
    );
    await batch.commit();

    await writeAuditLog({
      action: 'DISPUTE_FILED',
      actorRole: 'PLAYER',
      actorId: uid,
      actorLabel: player.displayName,
      subjectPlayerId: player.playerId,
      targetPlayerId: player.eliminatedById,
      metadata: {
        disputeId: dispute.disputeId,
        reason: parsed.data.reason,
        note: parsed.data.note,
      },
    });

    return NextResponse.json({
      ok: true,
      disputeId: dispute.disputeId,
      message: 'Dispute logged. Coordinators and marshals have been alerted.',
    });
  } catch (err) {
    console.error('[api/play/dispute]', err);
    return NextResponse.json(
      { error: 'Unable to file dispute right now.' },
      { status: 500 }
    );
  }
}
