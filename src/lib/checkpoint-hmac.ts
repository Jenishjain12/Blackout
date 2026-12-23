import crypto from 'node:crypto';
import { getCheckpointHmacSecret } from '@/lib/env';

// ==============================================================================
// BLACKOUT // DETERMINISTIC HMAC ROTATING CHECKPOINT PIN & QR
// Zero extra Firestore writes per rotation!
// Accepts `currentBucket` and `previousBucket` (1 grace window).
// ==============================================================================

const UNAMBIGUOUS_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes 0/O/1/I

export function getTimeBucket(nowMs: number, rotationSeconds: number): number {
  const safeSec = Math.max(60, Math.floor(rotationSeconds));
  return Math.floor(nowMs / (safeSec * 1000));
}

export function deriveCheckpointDigest(input: {
  waveId: string;
  checkpointId: string;
  bucket: number;
  secret?: string;
}): Buffer {
  const secret = input.secret ?? getCheckpointHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${input.waveId}:${input.checkpointId}:${input.bucket}`)
    .digest();
}

/**
 * Derives an unambiguous 4-character rotating alphanumeric PIN deterministically.
 */
export function deriveRotatingCheckpointPin(input: {
  waveId: string;
  checkpointId: string;
  bucket: number;
  secret?: string;
}): string {
  const digest = deriveCheckpointDigest(input);
  let pin = '';
  for (let i = 0; i < 4; i++) {
    pin += UNAMBIGUOUS_ALPHABET[digest[i] % UNAMBIGUOUS_ALPHABET.length];
  }
  return pin;
}

/**
 * Derives truncated 12-hex-char HMAC for signed rotating kiosk QR:
 * `BLK:CHK:{checkpointId}:{bucket}:{truncatedHmac}`
 */
export function deriveRotatingCheckpointHmac(input: {
  waveId: string;
  checkpointId: string;
  bucket: number;
  secret?: string;
}): string {
  return deriveCheckpointDigest(input).toString('hex').slice(0, 12).toUpperCase();
}

export function buildRotatingCheckpointQrPayload(input: {
  waveId: string;
  checkpointId: string;
  bucket: number;
  secret?: string;
}): string {
  const mac = deriveRotatingCheckpointHmac(input);
  return `BLK:CHK:${input.checkpointId}:${input.bucket}:${mac}`;
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  const bufA = Buffer.from(normA, 'utf8');
  const bufB = Buffer.from(normB, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a rotating 4-char PIN against `currentBucket` and `previousBucket` (1 grace window).
 */
export function verifyRotatingCheckpointPin(input: {
  suppliedPin: string;
  waveId: string;
  checkpointId: string;
  nowMs: number;
  rotationSeconds: number;
  secret?: string;
}): { valid: boolean; reason?: 'EXPIRED_OR_INVALID' } {
  const clean = input.suppliedPin.trim().toUpperCase();
  if (clean.length !== 4) {
    return { valid: false, reason: 'EXPIRED_OR_INVALID' };
  }

  const currentBucket = getTimeBucket(input.nowMs, input.rotationSeconds);
  const candidates = [currentBucket, currentBucket - 1];

  for (const bucket of candidates) {
    const expected = deriveRotatingCheckpointPin({
      waveId: input.waveId,
      checkpointId: input.checkpointId,
      bucket,
      secret: input.secret,
    });
    if (timingSafeEqualHex(clean, expected)) {
      return { valid: true };
    }
  }
  return { valid: false, reason: 'EXPIRED_OR_INVALID' };
}

/**
 * Verifies a signed rotating kiosk QR token:
 * `checkpointId:bucket:truncatedHmac`
 */
export function verifyRotatingCheckpointQr(input: {
  tokenCheckpointId: string;
  tokenBucket: number;
  tokenHmac: string;
  expectedCheckpointId: string;
  waveId: string;
  nowMs: number;
  rotationSeconds: number;
  secret?: string;
}): { valid: boolean; reason?: 'WRONG_CHECKPOINT' | 'EXPIRED' | 'INVALID_HMAC' } {
  if (input.tokenCheckpointId !== input.expectedCheckpointId) {
    return { valid: false, reason: 'WRONG_CHECKPOINT' };
  }

  const currentBucket = getTimeBucket(input.nowMs, input.rotationSeconds);
  if (input.tokenBucket < currentBucket - 1 || input.tokenBucket > currentBucket) {
    return { valid: false, reason: 'EXPIRED' };
  }

  const expectedHmac = deriveRotatingCheckpointHmac({
    waveId: input.waveId,
    checkpointId: input.expectedCheckpointId,
    bucket: input.tokenBucket,
    secret: input.secret,
  });

  if (!timingSafeEqualHex(input.tokenHmac, expectedHmac)) {
    return { valid: false, reason: 'INVALID_HMAC' };
  }

  return { valid: true };
}
