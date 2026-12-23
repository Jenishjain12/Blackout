import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import type { ReplayChunkDoc, ReplayFullPayload, ReplayMetaDoc, ReplayTrack } from '@/types/game';

/**
 * Full compiled replay for Admin preview (works even before ENDED or publishing).
 */
export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const metaSnap = await db.collection('replay_compiled').doc('meta').get();
  if (!metaSnap.exists) {
    return NextResponse.json(
      { error: 'No compiled replay found. Compile or seed a demo replay first.' },
      { status: 404 }
    );
  }
  const meta = metaSnap.data() as ReplayMetaDoc;
  const chunksSnap = await db.collection('replay_chunks').orderBy('chunkIndex', 'asc').get();
  const tracks: ReplayTrack[] = [];
  for (const d of chunksSnap.docs) {
    const ch = d.data() as ReplayChunkDoc;
    tracks.push(...ch.tracks);
  }

  const payload: ReplayFullPayload = { meta, tracks };
  return NextResponse.json({ ok: true, replay: payload });
}
