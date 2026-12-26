import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyReviewerActorAuth } from '@/lib/auth';
import { DEFAULT_PHOTO_TAG_CONFIG } from '@/lib/photo-tag-service';
import { getCachedGameState } from '@/lib/server-game';
import type { PhotoTagConfig, PhotoTagDoc } from '@/types/game';

/**
 * Speed-optimized review queue (`ADMIN` / `MARSHAL` / `REVIEWER`).
 * NEVER embeds `imageBase64` — images stream from `/api/review/photo-tags/[id]/image`.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyReviewerActorAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const statusFilter = (req.nextUrl.searchParams.get('status') || 'PENDING').toUpperCase();
  const claimTop = req.nextUrl.searchParams.get('claim') === 'true';

  const gs = await getCachedGameState();
  const cfg: PhotoTagConfig = { ...DEFAULT_PHOTO_TAG_CONFIG, ...(gs.photoTagConfig ?? {}) };

  let query: FirebaseFirestore.Query = db.collection('photo_tags');
  if (statusFilter === 'PENDING' || statusFilter === 'ESCALATED') {
    query = query
      .where('status', '==', statusFilter)
      .orderBy('serverReceivedAtMs', 'asc')
      .limit(25);
  } else if (statusFilter === 'RESOLVED') {
    query = query
      .where('status', 'in', ['APPROVED', 'REJECTED', 'SUPERSEDED', 'DQ_ISSUED', 'REVERTED_BY_ADMIN'])
      .limit(25);
  } else {
    query = query.orderBy('serverReceivedAtMs', 'desc').limit(30);
  }

  const [snap, pendingCountSnap, escalatedCountSnap, approvedSnap] = await Promise.all([
    query.get(),
    db.collection('photo_tags').where('status', '==', 'PENDING').count().get(),
    db.collection('photo_tags').where('status', '==', 'ESCALATED').count().get(),
    db.collection('photo_tags').where('status', '==', 'APPROVED').count().get(),
  ]);

  const items = snap.docs.map((d) => d.data() as PhotoTagDoc);

  // Soft 20s review lease so 3-4 operators naturally fan out without colliding
  if (claimTop && statusFilter === 'PENDING' && items.length > 0) {
    const candidate = items.find(
      (i) => !i.lease || i.lease.expiresAtMs <= nowMs || i.lease.actorId === auth.actorId
    );
    if (candidate) {
      const lease = {
        actorId: auth.actorId,
        actorRole: auth.role,
        expiresAtMs: nowMs + cfg.reviewLeaseSeconds * 1000,
      };
      await db.collection('photo_tags').doc(candidate.id).set({ lease }, { merge: true }).catch(() => undefined);
      candidate.lease = lease;
    }
  }

  // Avg latency across recently reviewed items
  const reviewed = items.filter((i) => i.reviewedAtMs && i.reviewedAtMs > i.serverReceivedAtMs);
  const avgReviewLatencySec =
    reviewed.length > 0
      ? Math.round(
          (reviewed.reduce((acc, r) => acc + (r.reviewedAtMs! - r.serverReceivedAtMs), 0) /
            reviewed.length /
            1000) *
            10
        ) / 10
      : null;

  return NextResponse.json(
    {
      ok: true,
      role: auth.role,
      items,
      counts: {
        pending: pendingCountSnap.data().count,
        escalated: escalatedCountSnap.data().count,
        approved: approvedSnap.data().count,
        avgReviewLatencySec,
      },
      serverNowMs: nowMs,
    },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
}
