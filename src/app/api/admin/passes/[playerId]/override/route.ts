import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { passOverrideSchema } from '@/lib/validation';
import { buildPlayerPrivatePassView, DEFAULT_PASS_CONFIG } from '@/lib/pass-engine';
import { formatPublicCode } from '@/lib/game-engine';
import { getOrInitGameState, writeAuditLog } from '@/lib/server-game';
import type { PassConfig, PassRedemptionDoc, PassRedemptionSlot, PlayerAdminDoc } from '@/types/game';

export async function POST(
  req: Request,
  context: { params: Promise<{ playerId: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = passOverrideSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid override payload.' },
      { status: 400 }
    );
  }

  const { playerId } = await context.params;
  const { action, benefit, note } = parsed.data;
  const db = getAdminDb();
  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const passConfig: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(gs.passConfig ?? {}) };

  const pRef = db.collection('players_admin').doc(playerId);
  const pSnap = await pRef.get();
  if (!pSnap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }
  const player = pSnap.data() as PlayerAdminDoc;

  const markSlot: PassRedemptionSlot | null =
    action === 'MARK_REDEEMED'
      ? {
          redeemed: true,
          redeemedAt: nowMs,
          redeemedByActorId: auth.user.uid,
          redeemedByRole: 'ADMIN',
          deskLabel: 'Admin Override',
          method: 'ADMIN_OVERRIDE',
          note,
        }
      : null;

  const patch: Partial<PlayerAdminDoc> = { updatedAtMs: nowMs };
  if (benefit === 'REFRESHMENT' || benefit === 'COMBINED') {
    patch.refreshmentRedemption = markSlot;
  }
  if (benefit === 'JAMMING' || benefit === 'COMBINED') {
    patch.jammingRedemption = markSlot;
  }

  const updatedPlayer: PlayerAdminDoc = { ...player, ...patch };
  const batch = db.batch();
  batch.set(pRef, patch, { merge: true });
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

  const redRef = db.collection('pass_redemptions').doc();
  batch.set(redRef, {
    id: redRef.id,
    playerId,
    publicCode: player.publicCode || formatPublicCode(player.badgeNumber),
    displayName: player.displayName,
    branch: player.branch,
    year: player.year,
    playerStatusAtScan: player.status,
    benefit,
    result: action === 'MARK_REDEEMED' ? 'REDEEMED' : 'UNDONE_BY_ADMIN',
    method: 'ADMIN_OVERRIDE',
    deskLabel: 'Admin Override',
    actorId: auth.user.uid,
    actorRole: 'ADMIN',
    note,
    redeemedAtMs: nowMs,
    isDemo: Boolean(player.isDemo),
  } satisfies PassRedemptionDoc);
  await batch.commit();

  await writeAuditLog({
    action: action === 'MARK_REDEEMED' ? 'PASS_ADMIN_MARKED' : 'PASS_ADMIN_UNDONE',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    subjectPlayerId: playerId,
    metadata: { benefit, note },
  });

  return NextResponse.json({
    ok: true,
    message:
      action === 'MARK_REDEEMED'
        ? `Marked ${benefit} redeemed for ${player.displayName}.`
        : `Undid ${benefit} redemption for ${player.displayName}.`,
  });
}
