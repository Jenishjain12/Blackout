import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { getRateLimitSalt } from '@/lib/env';

// ==============================================================================
// BLACKOUT // FIRESTORE-PERSISTED FIXED-WINDOW RATE LIMITER
// Zero in-memory Maps (survives Vercel serverless cold starts!).
// Never stores raw client IP addresses — only salted SHA-256 hashes.
// ==============================================================================

export interface RateLimitDoc {
  bucketKey: string;
  routeKey: string;
  count: number;
  windowStartMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export interface RateLimitOutcome {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
  expiresAtMs: number;
}

export interface RateLimitStore {
  hit(input: {
    routeKey: string;
    identityHash: string;
    limit: number;
    windowMs: number;
    nowMs: number;
  }): Promise<RateLimitOutcome>;
}

export function extractClientIp(req: NextRequest | Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) {
    return fwd.split(',')[0].trim() || 'unknown';
  }
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

export function hashIdentity(rawIdentity: string, salt = getRateLimitSalt()): string {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${rawIdentity.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 32);
}

export function hashClientIp(req: NextRequest | Request): string {
  return hashIdentity(`ip:${extractClientIp(req)}`);
}

export function buildRateLimitBucketKey(
  routeKey: string,
  identityHash: string,
  salt = getRateLimitSalt()
): string {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${routeKey}:${identityHash}`)
    .digest('hex');
}

/**
 * Pure fixed-window transition logic (unit-testable across simulated cold starts).
 */
export function evaluateFixedWindowHit(input: {
  existing: Pick<RateLimitDoc, 'count' | 'windowStartMs'> | null;
  limit: number;
  windowMs: number;
  nowMs: number;
}): { allowed: boolean; count: number; windowStartMs: number; expiresAtMs: number; retryAfterSeconds: number } {
  const { existing, limit, windowMs, nowMs } = input;
  const expired = !existing || nowMs - existing.windowStartMs >= windowMs;

  if (expired) {
    const expiresAtMs = nowMs + windowMs;
    return {
      allowed: true,
      count: 1,
      windowStartMs: nowMs,
      expiresAtMs,
      retryAfterSeconds: 0,
    };
  }

  const nextCount = existing.count + 1;
  const expiresAtMs = existing.windowStartMs + windowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));

  return {
    allowed: nextCount <= limit,
    count: nextCount,
    windowStartMs: existing.windowStartMs,
    expiresAtMs,
    retryAfterSeconds: nextCount <= limit ? 0 : retryAfterSeconds,
  };
}

export async function checkFirestoreRateLimit(input: {
  routeKey: string;
  identity: string; // UID or hashed IP (never raw IP stored)
  limit: number;
  windowMs: number;
  nowMs?: number;
}): Promise<RateLimitOutcome> {
  const nowMs = input.nowMs ?? Date.now();
  const identityHash = hashIdentity(input.identity);
  const bucketKey = buildRateLimitBucketKey(input.routeKey, identityHash);
  const ref = getAdminDb().collection('rate_limits').doc(bucketKey);

  return getAdminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? (snap.data() as RateLimitDoc) : null;
    const res = evaluateFixedWindowHit({
      existing,
      limit: input.limit,
      windowMs: input.windowMs,
      nowMs,
    });

    // Only write when allowed or transitioning window (saves Firestore write quota during floods!)
    if (res.allowed || !existing || existing.count <= input.limit + 1) {
      const doc: RateLimitDoc = {
        bucketKey,
        routeKey: input.routeKey,
        count: res.count,
        windowStartMs: res.windowStartMs,
        expiresAtMs: res.expiresAtMs,
        updatedAtMs: nowMs,
      };
      tx.set(ref, doc);
    }

    return {
      allowed: res.allowed,
      count: res.count,
      limit: input.limit,
      retryAfterSeconds: res.retryAfterSeconds,
      expiresAtMs: res.expiresAtMs,
    };
  });
}

export function rateLimit429Response(
  message: string,
  retryAfterSeconds: number
): NextResponse {
  return NextResponse.json(
    {
      error: message,
      code: 'RATE_LIMITED',
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(Math.max(1, retryAfterSeconds)),
      },
    }
  );
}

/**
 * Chunked cleanup of expired `rate_limits` docs for Admin maintenance button.
 */
export async function purgeExpiredRateLimits(maxDocs = 400): Promise<number> {
  const nowMs = Date.now();
  const snap = await getAdminDb()
    .collection('rate_limits')
    .where('expiresAtMs', '<=', nowMs)
    .limit(maxDocs)
    .get();
  if (snap.empty) return 0;

  const batch = getAdminDb().batch();
  for (const d of snap.docs) {
    batch.delete(d.ref);
  }
  await batch.commit();
  return snap.size;
}
