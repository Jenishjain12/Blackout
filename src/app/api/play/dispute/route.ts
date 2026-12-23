import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { disputeRequestSchema } from '@/lib/validation';
import { DISPUTE_WINDOW_MS } from '@/lib/constants';
import { getSectorMap, writeAuditLog } from '@/lib/server-game';
import { redactForLog } from '@/lib/env';
import type { AuditLogDoc, DisputeDoc } from '@/types/game';

/**
 * Non-blocking dispute filing — NEVER sets `game_state/current.phase = 'PAUSED'`.
 */
export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = disputeRequestSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid dispute details.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const uid = auth.user.uid;
  const player = auth.player;
  const nowMs = Date.now();

  try {
    const isZoneDriftAppeal =
      parsed.data.reason === 'SAFE_ZONE_GPS_DRIFT' &&
      player.status === 'DISQUALIFIED' &&
      (player.eliminationMethod === 'SAFE_ZONE_VIOLATION' ||
        player.eliminationMethod === 'RED_ZONE_ELIMINATION');

    if (
      !isZoneDriftAppeal &&
      (player.status !== 'ELIMINATED' || !player.eliminatedAtMs || !player.eliminatedById)
    ) {
      return NextResponse.json(
        { error: 'Disputes can only be filed immediately after an elimination.' },
        { status: 409 }
      );
    }

    if (!player.eliminatedAtMs || nowMs - player.eliminatedAtMs > DISPUTE_WINDOW_MS) {
      return NextResponse.json(
        { error: 'The 5-minute self-service dispute window has expired. Contact a Marshal directly.' },
        { status: 409 }
      );
    }

    // Strict limit: max 1 dispute per eliminationEventId
    const existing = await db
      .collection('disputes')
      .where('eliminationEventId', '==', player.eliminationEventId || '')
      .where('reporterPlayerId', '==', player.playerId)
      .limit(1)
      .get();
    if (!existing.empty) {
      return NextResponse.json(
        { error: 'A dispute has already been queued for this elimination.' },
        { status: 409 }
      );
    }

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
      hunterPlayerId: player.eliminatedById || 'SYSTEM_ZONE_ENGINE',
      hunterName: player.eliminatedByName || 'Zone Enforcement',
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
      },
    });

    return NextResponse.json({
      ok: true,
      disputeId: dispute.disputeId,
      message: 'Dispute queued for Event Control — live match continues without pause.',
    });
  } catch (err) {
    console.error('[api/play/dispute]', redactForLog(err));
    return NextResponse.json({ error: 'Unable to file dispute right now.' }, { status: 500 });
  }
}
