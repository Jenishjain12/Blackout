import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { passSettingsSchema } from '@/lib/validation';
import { DEFAULT_PASS_CONFIG } from '@/lib/pass-engine';
import { gameStateRef, getOrInitGameState, writeAuditLog } from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type { PassConfig } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = passSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid pass settings.' },
      { status: 400 }
    );
  }

  const gs = await getOrInitGameState();
  const next: PassConfig = {
    ...DEFAULT_PASS_CONFIG,
    ...(gs.passConfig ?? {}),
    ...parsed.data,
  };
  const nowMs = Date.now();
  await gameStateRef().set({ passConfig: next, updatedAtMs: nowMs }, { merge: true });
  invalidateCache(CACHE_KEYS.GAME_STATE);

  await writeAuditLog({
    action: 'PASS_CONFIG_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: next as unknown as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, passConfig: next });
}
