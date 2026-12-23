import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminAwardsOverrideSchema } from '@/lib/validation';
import { AWARD_META } from '@/lib/awards';
import { formatPublicCode } from '@/lib/game-engine';
import { writeAuditLog } from '@/lib/server-game';
import type { AwardsSummaryDoc, PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminAwardsOverrideSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid override payload.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const { awardId, winnerPlayerId, excludePlayerId, reason } = parsed.data;
  const sumRef = db.collection('awards_summary').doc('current');
  const sumSnap = await sumRef.get();
  if (!sumSnap.exists) {
    return NextResponse.json({ error: 'Compute awards first before overriding.' }, { status: 409 });
  }
  const summary = sumSnap.data() as AwardsSummaryDoc;

  if (excludePlayerId) {
    await db.collection('players_admin').doc(excludePlayerId).set(
      { excludeFromMicroAwards: true, updatedAtMs: Date.now() },
      { merge: true }
    );
  }

  let nextWinner: PlayerAdminDoc | null = null;
  if (winnerPlayerId) {
    const pSnap = await db.collection('players_admin').doc(winnerPlayerId).get();
    if (!pSnap.exists) {
      return NextResponse.json({ error: 'Replacement player not found.' }, { status: 404 });
    }
    nextWinner = pSnap.data() as PlayerAdminDoc;
  }

  const meta = AWARD_META[awardId];
  summary.awards[awardId] = {
    ...summary.awards[awardId],
    awardId,
    title: meta.title,
    subtitle: meta.subtitle,
    accentHex: meta.accentHex,
    winnerPlayerId: nextWinner?.playerId ?? null,
    winnerPublicCode: nextWinner
      ? nextWinner.publicCode || formatPublicCode(nextWinner.badgeNumber)
      : null,
    winnerDisplayName: nextWinner?.displayName ?? null,
    winnerBranchYear: nextWinner ? `${nextWinner.branch} • ${nextWinner.year} YR` : null,
    isManualOverride: true,
    overrideReason: reason,
  };
  summary.computedAtMs = Date.now();
  await sumRef.set(summary);

  await writeAuditLog({
    action: 'AWARD_MANUAL_OVERRIDE',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    subjectPlayerId: winnerPlayerId,
    metadata: { awardId, excludePlayerId: excludePlayerId ?? null, reason },
  });

  return NextResponse.json({
    ok: true,
    summary,
    message: `${meta.title} overridden cleanly.`,
  });
}
