import { NextResponse, type NextRequest } from 'next/server';
import { verifyPlayerWithDeviceSession } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import {
  checkFirestoreRateLimit,
  hashClientIp,
  rateLimit429Response,
} from '@/lib/rate-limit';
import { tagRequestSchema } from '@/lib/validation';
import { describeWrongQrError, parseQrPayload } from '@/lib/qr-utils';
import { executeAtomicTag } from '@/lib/tag-transaction';
import { isCampusNatRelaxedEnv, redactForLog } from '@/lib/env';
import { getOrInitGameState } from '@/lib/server-game';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  // Validates BOTH Firebase Auth ID token AND httpOnly device session cookie
  const auth = await verifyPlayerWithDeviceSession(req);
  if (!auth.ok) return auth.response;

  if (auth.player.isRestricted) {
    return NextResponse.json(
      {
        error:
          'You are currently RESTRICTED due to a Red Zone violation. Exit the zone and request Marshal release.',
        code: 'PLAYER_RESTRICTED',
      },
      { status: 403 }
    );
  }

  if (auth.player.safeZoneExemptUntilMs && auth.player.safeZoneExemptUntilMs > Date.now()) {
    return NextResponse.json(
      {
        error:
          'Tagging is disabled while your temporary Safe Zone exemption is active.',
        code: 'EXEMPT_CANNOT_TAG',
      },
      { status: 403 }
    );
  }

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  // Enforce FREE_FOR_ALL PHOTO_TAG mode: QR elimination is retired (`410 GONE`)
  const modeCheckGs = await getOrInitGameState();
  if ((modeCheckGs.eliminationMode ?? 'PHOTO_TAG') === 'PHOTO_TAG') {
    return NextResponse.json(
      {
        error: 'QR elimination is disabled — use In-App Photo-Tag.',
        code: 'PHOTO_TAG_MODE_ACTIVE',
      },
      { status: 410 }
    );
  }

  const parsed = tagRequestSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid tag payload.' },
      { status: 400 }
    );
  }

  let tokenOrCode = parsed.data.tokenOrCode.trim();
  if (parsed.data.method === 'QR') {
    const qr = parseQrPayload(tokenOrCode);
    if (qr.kind !== 'TAG') {
      return NextResponse.json(
        { error: describeWrongQrError('TAG', qr.kind), code: 'WRONG_QR_TYPE' },
        { status: 400 }
      );
    }
    tokenOrCode = qr.token;
  } else if (!/^\d{4}$/.test(tokenOrCode)) {
    return NextResponse.json(
      { error: 'Enter the exact 4-digit code printed directly beneath your target’s back QR.' },
      { status: 400 }
    );
  }

  const ipHash = hashClientIp(req);
  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const relaxedIp = Boolean(gs.campusNatRelaxedIpLimits || isCampusNatRelaxedEnv());

  // Firestore-persisted rate limits
  const [uidLimit, ipLimit] = await Promise.all([
    checkFirestoreRateLimit({
      routeKey: 'play_tag_uid',
      identity: auth.user.uid,
      limit: 10,
      windowMs: 60 * 1000,
      nowMs,
    }),
    checkFirestoreRateLimit({
      routeKey: 'play_tag_ip',
      identity: ipHash,
      limit: relaxedIp ? 120 : 60,
      windowMs: 60 * 1000,
      nowMs,
    }),
  ]);

  if (!uidLimit.allowed) {
    return rateLimit429Response(
      `Slow down — retry in ${uidLimit.retryAfterSeconds}s.`,
      uidLimit.retryAfterSeconds
    );
  }
  if (!ipLimit.allowed) {
    return rateLimit429Response(
      `Network rate limit reached — retry in ${ipLimit.retryAfterSeconds}s.`,
      ipLimit.retryAfterSeconds
    );
  }

  try {
    const result = await executeAtomicTag({
      hunterPlayerId: auth.player.playerId,
      method: parsed.data.method,
      tokenOrCode,
      sectorId: parsed.data.sectorId ?? null,
      actorRole: 'PLAYER',
      actorId: auth.user.uid,
      actorLabel: auth.player.displayName,
      idempotencyKey: parsed.data.idempotencyKey,
      ipHash,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.message,
          code: result.code,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        {
          status: result.httpStatus,
          headers: result.retryAfterSeconds
            ? { 'Retry-After': String(result.retryAfterSeconds) }
            : undefined,
        }
      );
    }

    return NextResponse.json(result);
  } catch (err) {
    console.error('[api/play/tag]', redactForLog(err));
    return NextResponse.json(
      { error: 'Failed to process elimination transaction. Please retry.' },
      { status: 500 }
    );
  }
}
