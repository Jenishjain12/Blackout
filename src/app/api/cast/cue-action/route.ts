import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyCasterOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { DEFAULT_CASTER_CONFIG } from '@/lib/caster-engine';
import { sanitizeCasterBroadcast } from '@/lib/caster-sanitizer';
import { casterCueActionSchema } from '@/lib/validation';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  writeAuditLog,
} from '@/lib/server-game';
import type { CastStateDoc, CasterCueCard } from '@/types/game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyCasterOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = casterCueActionSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid cue action.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const isAdmin = auth.role === 'ADMIN';
  const castRef = db.collection('cast_state').doc('current');
  const [gameState, castSnap] = await Promise.all([getOrInitGameState(), castRef.get()]);
  const cfg = { ...DEFAULT_CASTER_CONFIG, ...(gameState.casterConfig ?? {}) };

  if (!castSnap.exists) {
    return NextResponse.json({ error: 'Cue feed not initialized yet.' }, { status: 404 });
  }

  const stateDoc = castSnap.data() as CastStateDoc;
  const targetCue = stateDoc.cachedFeed?.cues?.find((c) => c.id === parsed.data.cueId);

  if (!targetCue) {
    return NextResponse.json({ error: 'Cue expired or already cleared.' }, { status: 404 });
  }

  const cooldownMs = Math.max(30, Math.min(180, cfg.castCueCooldownSeconds)) * 1000;
  const nextCooldowns: Record<string, number> = {
    ...(stateDoc.cooldowns ?? {}),
    [targetCue.dedupeKey]: nowMs + cooldownMs,
  };
  const nextDismissed = Array.from(
    new Set([...(stateDoc.dismissedIds ?? []), targetCue.id])
  ).slice(-100);
  let nextSpoken: CasterCueCard[] = [...(stateDoc.spokenHistory ?? [])];

  if (parsed.data.action === 'SPOKEN') {
    nextSpoken = [{ ...targetCue, status: 'SPOKEN' as const }, ...nextSpoken].slice(0, 5);
  }

  let pushedAnnouncement = null;
  if (parsed.data.action === 'PUSH_BANNER') {
    if (!isAdmin && !cfg.casterCanTriggerDisplayBanners) {
      return NextResponse.json(
        { error: 'Display banner broadcasts are disabled for Caster role.' },
        { status: 403 }
      );
    }
    const rawBanner = targetCue.displayBannerText || targetCue.headline;
    const sanitized = sanitizeCasterBroadcast(rawBanner, gameState.phase);
    if (!sanitized.allowed) {
      return NextResponse.json(
        { error: sanitized.reason || 'Banner blocked by anti-spoiler sanitizer.' },
        { status: 400 }
      );
    }

    pushedAnnouncement = {
      id: crypto.randomUUID(),
      text: sanitized.cleanedText,
      level: targetCue.urgency === 'CRITICAL' ? 'CRITICAL' : 'INFO',
      createdAtMs: nowMs,
    } as const;

    await gameStateRef().set(
      { announcement: pushedAnnouncement, updatedAtMs: nowMs },
      { merge: true }
    );
    await addPublicEvent(
      {
        type: 'ANNOUNCEMENT',
        message: sanitized.cleanedText,
        attributionState: gameState.attributionMode,
      },
      nowMs
    );
    nextSpoken = [{ ...targetCue, status: 'SPOKEN' as const }, ...nextSpoken].slice(0, 5);
  }

  const remainingCues = (stateDoc.cachedFeed?.cues ?? []).filter((c) => c.id !== targetCue.id);

  await castRef.set(
    {
      ...stateDoc,
      cooldowns: nextCooldowns,
      dismissedIds: nextDismissed,
      spokenHistory: nextSpoken,
      cachedFeed: {
        ...stateDoc.cachedFeed,
        cues: remainingCues,
        spokenHistory: nextSpoken,
      },
    },
    { merge: true }
  );

  await writeAuditLog({
    action: `CASTER_CUE_${parsed.data.action}`,
    actorRole: auth.role,
    actorId: auth.actorId,
    actorLabel: auth.actorLabel,
    metadata: {
      cueId: targetCue.id,
      category: targetCue.category,
      dedupeKey: targetCue.dedupeKey,
      pushedText: pushedAnnouncement?.text ?? null,
    },
  }).catch(() => undefined);

  return NextResponse.json(
    {
      ok: true,
      action: parsed.data.action,
      pushedAnnouncement,
      remainingCues,
      spokenHistory: nextSpoken,
    },
    { headers: { 'Cache-Control': 'no-store, private' } }
  );
}
