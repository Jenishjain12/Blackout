import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { verifyCasterOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { checkFirestoreRateLimit, rateLimit429Response } from '@/lib/rate-limit';
import { DEFAULT_CASTER_CONFIG } from '@/lib/caster-engine';
import { sanitizeCasterBroadcast } from '@/lib/caster-sanitizer';
import { casterAnnounceSchema } from '@/lib/validation';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyCasterOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = casterAnnounceSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Enter a valid safe announcement.' },
      { status: 400 }
    );
  }

  const state = await getOrInitGameState();
  const cfg = { ...DEFAULT_CASTER_CONFIG, ...(state.casterConfig ?? {}) };
  if (auth.role !== 'ADMIN' && !cfg.casterCanTriggerDisplayBanners) {
    return NextResponse.json(
      { error: 'Display banner broadcasts are disabled for Caster role.' },
      { status: 403 }
    );
  }

  // Throttle PA banner pushes to 1 per 15s (saves Firestore writes & stops spam)
  const rate = await checkFirestoreRateLimit({
    routeKey: 'caster_announce',
    identity: auth.actorId,
    limit: 1,
    windowMs: 15_000,
  });
  if (!rate.allowed) {
    return rateLimit429Response(
      `Wait ${rate.retryAfterSeconds}s before sending another banner.`,
      rate.retryAfterSeconds
    );
  }

  const sanitized = sanitizeCasterBroadcast(parsed.data.text, state.phase);
  if (!sanitized.allowed) {
    return NextResponse.json(
      {
        error: sanitized.reason || 'Blocked by PA anti-spoiler sanitizer.',
        blocked: true,
      },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const announcement = {
    id: crypto.randomUUID(),
    text: sanitized.cleanedText,
    level: parsed.data.level,
    createdAtMs: nowMs,
  };

  await gameStateRef().set({ announcement, updatedAtMs: nowMs }, { merge: true });
  invalidateCache(CACHE_KEYS.GAME_STATE);
  await addPublicEvent(
    {
      type: 'ANNOUNCEMENT',
      message: `${parsed.data.level}: ${sanitized.cleanedText}`,
      attributionState: state.attributionMode,
    },
    nowMs
  );

  await writeAuditLog({
    action: 'CASTER_ANNOUNCEMENT',
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    metadata: announcement,
  }).catch(() => undefined);

  return NextResponse.json(
    { ok: true, announcement },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
}
