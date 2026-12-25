import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminAnnouncementSchema } from '@/lib/validation';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminAnnouncementSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid announcement.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const state = await getOrInitGameState();

  if (parsed.data.clear || !parsed.data.text) {
    await gameStateRef().set({ announcement: null, updatedAtMs: nowMs }, { merge: true });
    invalidateCache(CACHE_KEYS.GAME_STATE);
    return NextResponse.json({ ok: true, cleared: true });
  }

  const announcement = {
    id: crypto.randomUUID(),
    text: parsed.data.text,
    level: parsed.data.level,
    createdAtMs: nowMs,
  };

  await gameStateRef().set({ announcement, updatedAtMs: nowMs }, { merge: true });
  invalidateCache(CACHE_KEYS.GAME_STATE);
  await addPublicEvent(
    {
      type: 'ANNOUNCEMENT',
      message: `${parsed.data.level}: ${parsed.data.text}`,
      attributionState: state.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'ANNOUNCEMENT_BROADCAST',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: announcement,
  });

  return NextResponse.json({ ok: true, announcement });
}
