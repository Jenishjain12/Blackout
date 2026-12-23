import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanitizeReplayForPrivacy } from '@/lib/replay-compiler';
import { getOrInitGameState } from '@/lib/server-game';
import type { ReplayChunkDoc, ReplayFullPayload, ReplayMetaDoc, ReplayTrack } from '@/types/game';

/**
 * Public post-game replay endpoint (`/display` & `/replay`).
 * HARD SPOILER LOCK: returns `403 REPLAY_LOCKED` unless `phase === 'ENDED' && replayPublished === true`.
 */
export async function GET() {
  const gs = await getOrInitGameState();
  const db = getAdminDb();
  const metaSnap = await db.collection('replay_compiled').doc('meta').get();

  if (!metaSnap.exists) {
    return NextResponse.json(
      { error: 'Replay is not compiled yet.', code: 'REPLAY_NOT_FOUND' },
      { status: 404 }
    );
  }

  const meta = metaSnap.data() as ReplayMetaDoc;
  const allowPublic =
    gs.phase === 'ENDED' && meta.replayPublished === true;

  if (!allowPublic && !gs.displayReplayActive) {
    return NextResponse.json(
      {
        error: 'Replay unlocks after the final showdown concludes.',
        code: 'REPLAY_LOCKED',
      },
      { status: 403 }
    );
  }

  const chunksSnap = await db.collection('replay_chunks').orderBy('chunkIndex', 'asc').get();
  const tracks: ReplayTrack[] = [];
  for (const d of chunksSnap.docs) {
    const ch = d.data() as ReplayChunkDoc;
    tracks.push(...ch.tracks);
  }

  const sanitized = sanitizeReplayForPrivacy(
    { meta, tracks } as ReplayFullPayload,
    meta.replayPrivacyMode
  );

  return NextResponse.json(
    { ok: true, replay: sanitized },
    {
      headers: {
        'Cache-Control': 'public, max-age=60, s-maxage=300',
      },
    }
  );
}
