import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminGpsPurgeSchema } from '@/lib/validation';
import { getLocationStore } from '@/lib/location-store';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';

/**
 * Post-Event Privacy Purge with granular separation:
 *  - `purgeLiveLocations`: wipes raw `player_locations` & `reveal_snapshots`
 *  - `purgeCompiledReplay`: wipes `replay_compiled/meta` & `replay_chunks/*`
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let purgeLiveLocations = true;
  let purgeCompiledReplay = false;

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (contentLength > 0) {
    const bodyRes = await readBoundedJson(req);
    if (!bodyRes.ok) return bodyRes.response;
    const parsed = adminGpsPurgeSchema.safeParse(bodyRes.body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid purge options.' }, { status: 400 });
    }
    purgeLiveLocations = parsed.data.purgeLiveLocations;
    purgeCompiledReplay = parsed.data.purgeCompiledReplay;
  }

  const db = getAdminDb();
  let locationsPurged = 0;
  let snapshotsPurged = 0;
  let replayChunksPurged = 0;

  if (purgeLiveLocations) {
    locationsPurged = await getLocationStore().purgeAllLocations(400);
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection('reveal_snapshots').limit(400).get();
      if (snap.empty) break;
      const batch = db.batch();
      for (const d of snap.docs) batch.delete(d.ref);
      await batch.commit();
      snapshotsPurged += snap.size;
      if (snap.size < 400) break;
    }
    await gameStateRef().set({ activeReveal: null, updatedAtMs: Date.now() }, { merge: true });
  }

  if (purgeCompiledReplay) {
    const chunksSnap = await db.collection('replay_chunks').get();
    const batch = db.batch();
    batch.delete(db.collection('replay_compiled').doc('meta'));
    for (const d of chunksSnap.docs) {
      batch.delete(d.ref);
      replayChunksPurged++;
    }
    await batch.commit();
    await gameStateRef().set(
      { replayPublished: false, displayReplayActive: false, updatedAtMs: Date.now() },
      { merge: true }
    );
  }

  await writeAuditLog({
    action: 'GPS_DATA_PURGED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { locationsPurged, snapshotsPurged, replayChunksPurged },
  });

  return NextResponse.json({
    ok: true,
    locationsPurged,
    snapshotsPurged,
    replayChunksPurged,
    message: `Purged ${locationsPurged} GPS fix(es), ${snapshotsPurged} reveal snapshot(s), and ${replayChunksPurged} replay chunk(s).`,
  });
}
