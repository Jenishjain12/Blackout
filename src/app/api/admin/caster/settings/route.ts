import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { DEFAULT_CASTER_CONFIG } from '@/lib/caster-engine';
import { adminCasterSettingsSchema } from '@/lib/validation';
import { gameStateRef, getOrInitGameState, writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminCasterSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid Caster configuration.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const state = await getOrInitGameState();
  const nextConfig = {
    ...DEFAULT_CASTER_CONFIG,
    ...(state.casterConfig ?? {}),
    ...parsed.data,
  };

  await gameStateRef().set(
    { casterConfig: nextConfig, updatedAtMs: nowMs },
    { merge: true }
  );
  // Invalidate cast_state cache immediately so changes apply on next MC poll
  await getAdminDb()
    .collection('cast_state')
    .doc('current')
    .set({ lastComputedAtMs: 0 }, { merge: true });

  await writeAuditLog({
    action: 'CASTER_SETTINGS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: nextConfig,
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, casterConfig: nextConfig });
}
