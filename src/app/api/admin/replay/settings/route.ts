import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminReplaySettingsSchema } from '@/lib/validation';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminReplaySettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid replay settings.' }, { status: 400 });
  }

  const db = getAdminDb();
  const metaPatch: Record<string, unknown> = {};
  if (parsed.data.replayPublished !== undefined) metaPatch.replayPublished = parsed.data.replayPublished;
  if (parsed.data.replayPrivacyMode !== undefined) metaPatch.replayPrivacyMode = parsed.data.replayPrivacyMode;

  if (Object.keys(metaPatch).length > 0) {
    await db.collection('replay_compiled').doc('meta').set(metaPatch, { merge: true });
  }

  const gsPatch: Record<string, unknown> = { updatedAtMs: Date.now() };
  if (parsed.data.replayPublished !== undefined) gsPatch.replayPublished = parsed.data.replayPublished;
  if (parsed.data.displayReplayActive !== undefined) {
    gsPatch.displayReplayActive = parsed.data.displayReplayActive;
    if (parsed.data.displayReplayActive) {
      // Only one ceremony overlay occupies /display at a time
      gsPatch.displayAwardsCarouselActive = false;
    }
  }
  await gameStateRef().set(gsPatch, { merge: true });

  await writeAuditLog({
    action: 'REPLAY_SETTINGS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: parsed.data as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, message: 'Replay settings saved.' });
}
