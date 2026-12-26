import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import {
  buildPlayerPrivatePassView,
  createPassTokenBundle,
  DEFAULT_PASS_CONFIG,
} from '@/lib/pass-engine';
import { getOrInitGameState, writeAuditLog } from '@/lib/server-game';
import type { PassConfig, PlayerAdminDoc } from '@/types/game';

/**
 * Idempotent backfill generating `passToken` + syncing `players_private/{uid}.pass`
 * for any pre-existing roster player missing a digital pass token.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };

  const snap = await db.collection('players_admin').get();
  let batch = db.batch();
  let ops = 0;
  let updatedCount = 0;

  for (const d of snap.docs) {
    const p = d.data() as PlayerAdminDoc;
    if (p.passToken && p.passTokenHash) continue;

    const bundle = createPassTokenBundle();
    batch.set(
      d.ref,
      { ...bundle, updatedAtMs: nowMs },
      { merge: true }
    );
    ops++;
    if (p.uid) {
      batch.set(
        db.collection('players_private').doc(p.uid),
        {
          pass: buildPlayerPrivatePassView({
            player: { ...p, ...bundle },
            passConfig,
          }),
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      ops++;
    }
    updatedCount++;
    if (ops >= 380) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();

  if (updatedCount > 0) {
    await writeAuditLog({
      action: 'PASS_TOKENS_BACKFILLED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { updatedCount },
    });
  }

  return NextResponse.json({
    ok: true,
    updatedCount,
    message:
      updatedCount > 0
        ? `Generated digital MY PASS tokens for ${updatedCount} player(s).`
        : 'All players already have valid pass tokens.',
  });
}
