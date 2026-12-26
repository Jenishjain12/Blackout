import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import {
  buildPlayerPrivatePassView,
  DEFAULT_PASS_CONFIG,
  generatePassToken,
  hashPassToken,
} from '@/lib/pass-engine';
import { getOrInitGameState, writeAuditLog } from '@/lib/server-game';
import type { PassConfig, PlayerAdminDoc } from '@/types/game';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };

  const pRef = db.collection('players_admin').doc(id);
  const pSnap = await pRef.get();
  if (!pSnap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }
  const player = pSnap.data() as PlayerAdminDoc;

  const newToken = generatePassToken();
  const newHash = hashPassToken(newToken);
  const prevRevoked = player.revokedPassTokenHashes ?? [];
  const nextRevoked = player.passTokenHash
    ? [...prevRevoked, player.passTokenHash].slice(-10)
    : prevRevoked.slice(-10);
  const nextVersion = (player.passVersion ?? 1) + 1;

  const updatedPlayer: PlayerAdminDoc = {
    ...player,
    passToken: newToken,
    passTokenHash: newHash,
    passVersion: nextVersion,
    revokedPassTokenHashes: nextRevoked,
    updatedAtMs: nowMs,
  };

  const batch = db.batch();
  batch.set(
    pRef,
    {
      passToken: newToken,
      passTokenHash: newHash,
      passVersion: nextVersion,
      revokedPassTokenHashes: nextRevoked,
      updatedAtMs: nowMs,
    },
    { merge: true }
  );
  if (player.uid) {
    batch.set(
      db.collection('players_private').doc(player.uid),
      {
        pass: buildPlayerPrivatePassView({ player: updatedPlayer, passConfig }),
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
  }
  await batch.commit();

  await writeAuditLog({
    action: 'PASS_REISSUED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    subjectPlayerId: id,
    metadata: { passVersion: nextVersion },
  });

  return NextResponse.json({
    ok: true,
    passVersion: nextVersion,
    message: `Pass QR rotated (v${nextVersion}) for ${player.displayName}. Old QR invalidated immediately.`,
  });
}
