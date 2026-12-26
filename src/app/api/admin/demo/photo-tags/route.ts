import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { readBoundedJson, MAX_BODY_BYTES_EVIDENCE } from '@/lib/http-security';
import { formatPublicCode } from '@/lib/game-engine';
import { submitPhotoTag } from '@/lib/photo-tag-service';
import type { ComplianceEvidencePayload, PlayerAdminDoc } from '@/types/game';

/**
 * Seeds 5 synthetic Demo Photo-Tags (incl. 1 MUTUAL_CAPTURE_RACE Δ ~0.4s and
 * 1 Red-Zone warning case) using client-rendered procedural canvas images.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json({ error: 'Demo mode disabled.' }, { status: 403 });
  }

  const bodyRes = await readBoundedJson(req, MAX_BODY_BYTES_EVIDENCE);
  if (!bodyRes.ok) return bodyRes.response;

  const evidence = (bodyRes.body as { evidence?: ComplianceEvidencePayload })?.evidence;
  if (!evidence) {
    return NextResponse.json({ error: 'Synthetic demo image payload required.' }, { status: 400 });
  }

  const aliveSnap = await getAdminDb()
    .collection('players_admin')
    .where('status', '==', 'ALIVE')
    .limit(6)
    .get();
  const players = aliveSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  if (players.length < 4) {
    return NextResponse.json(
      { error: 'Seed demo players first (need >= 4 alive players).' },
      { status: 409 }
    );
  }

  const codeOf = (p: PlayerAdminDoc) => p.publicCode || formatPublicCode(p.badgeNumber);
  const now = Date.now();
  const createdIds: string[] = [];

  // 1 & 2: Mutual Capture Race (p0 -> p1, then p1 -> p0)
  const pairs: Array<[PlayerAdminDoc, PlayerAdminDoc | null, string]> = [
    [players[0], players[1], 'DEMO MUTUAL RACE — Capture 1 (earlier)'],
    [players[1], players[0], 'DEMO MUTUAL RACE — Capture 2 (later)'],
    [players[2], players[3], 'Blue hoodie near Canteen steps'],
    [players[3], null, 'Unsure bib — face/outfit only'],
    [players[2], players[1], 'Multi-hunter same target demo'],
  ];

  for (const [h, t, note] of pairs) {
    const res = await submitPhotoTag({
      hunter: h,
      claimedTargetPublicCode: t ? codeOf(t) : null,
      note,
      clientCapturedAtMs: now,
      evidence: { ...evidence, captureSource: 'DEMO_SYNTHETIC' },
      allowDemoSynthetic: true,
    });
    if (res.ok) createdIds.push(res.tag.id);
  }

  return NextResponse.json({
    ok: true,
    createdCount: createdIds.length,
    message: `Seeded ${createdIds.length} demo photo-tags (incl. mutual race & multi-hunter conflict). Open /marshal/reviews!`,
  });
}
