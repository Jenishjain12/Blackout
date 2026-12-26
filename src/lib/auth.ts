import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminApp, getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { getAppCheck } from 'firebase-admin/app-check';
import {
  DEVICE_SESSION_COOKIE_NAME,
  MARSHAL_COOKIE_NAME,
} from '@/lib/constants';
import {
  getPassDeskPinHash,
  getReviewerPinHash,
  getSessionSigningSecret,
  isAppCheckEnforced,
} from '@/lib/env';
import { timingSafeEqualStr } from '@/lib/game-engine';
import type { PlayerAdminDoc } from '@/types/game';

export interface VerifiedUser {
  uid: string;
  email: string | null;
  isAnonymous: boolean;
  claims: Record<string, unknown>;
}

export interface MarshalSession {
  marshalId: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

export function extractBearerToken(req: NextRequest | Request): string | null {
  const authHeader = req.headers.get('authorization') || req.headers.get('Authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function generateDeviceSessionToken(): string {
  return crypto.randomBytes(32).toString('hex'); // 256-bit CSPRNG
}

export function hashDeviceSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function setDeviceSessionCookie(res: NextResponse, rawToken: string): void {
  res.cookies.set(DEVICE_SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 12 * 60 * 60, // 12h covers entire fest day
  });
}

export function clearDeviceSessionCookie(res: NextResponse): void {
  res.cookies.delete(DEVICE_SESSION_COOKIE_NAME);
}

/**
 * Optional Firebase App Check verification (env-gated via ENABLE_APP_CHECK='true').
 */
export async function verifyOptionalAppCheck(
  req: NextRequest | Request
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  if (!isAppCheckEnforced()) {
    return { ok: true };
  }
  const appCheckToken = req.headers.get('x-firebase-appcheck');
  if (!appCheckToken) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'App attestation required. Reload the app in a supported browser.' },
        { status: 401 }
      ),
    };
  }
  try {
    await getAppCheck(getAdminApp()).verifyToken(appCheckToken);
    return { ok: true };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid app attestation token.' },
        { status: 401 }
      ),
    };
  }
}

export async function verifyFirebaseUser(
  req: NextRequest | Request
): Promise<{ ok: true; user: VerifiedUser } | { ok: false; response: NextResponse }> {
  const appCheck = await verifyOptionalAppCheck(req);
  if (!appCheck.ok) return appCheck;

  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Authentication required. Please reload and reconnect.' },
        { status: 401 }
      ),
    };
  }

  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    const provider = decoded.firebase?.sign_in_provider;
    return {
      ok: true,
      user: {
        uid: decoded.uid,
        email: decoded.email ?? null,
        isAnonymous: provider === 'anonymous',
        claims: decoded as unknown as Record<string, unknown>,
      },
    };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid or expired session token. Please sign in again.' },
        { status: 401 }
      ),
    };
  }
}

/**
 * Pure validator for device session binding (unit-testable).
 * Enforces constant-time hash comparison against `player.activeSessionHash`.
 */
export function verifyDeviceSessionBinding(input: {
  cookieToken: string | undefined | null;
  storedSessionHash: string | undefined | null;
}): { ok: true } | { ok: false; code: 'SESSION_REPLACED'; message: string } {
  // Backward-compatible only when an older pre-hardening player doc has never been issued a hash yet
  if (!input.storedSessionHash) {
    return { ok: true };
  }
  if (!input.cookieToken || input.cookieToken.trim().length < 16) {
    return {
      ok: false,
      code: 'SESSION_REPLACED',
      message: 'This badge is active on another device. Visit a Marshal if you switched phones.',
    };
  }
  const candidateHash = hashDeviceSessionToken(input.cookieToken);
  if (!timingSafeEqualStr(candidateHash, input.storedSessionHash)) {
    return {
      ok: false,
      code: 'SESSION_REPLACED',
      message: 'This badge is active on another device. Visit a Marshal if you switched phones.',
    };
  }
  return { ok: true };
}

/**
 * Verifies BOTH:
 *  1) Valid Firebase Auth ID token, AND
 *  2) Matching `httpOnly` device session cookie (`sha256(cookie) === activeSessionHash`).
 */
export async function verifyPlayerWithDeviceSession(
  req: NextRequest
): Promise<
  | { ok: true; user: VerifiedUser; player: PlayerAdminDoc }
  | { ok: false; response: NextResponse }
> {
  const auth = await verifyFirebaseUser(req);
  if (!auth.ok) return auth;

  const snap = await getAdminDb()
    .collection('players_admin')
    .where('uid', '==', auth.user.uid)
    .limit(1)
    .get();

  if (snap.empty) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Player badge not linked to this device.' },
        { status: 404 }
      ),
    };
  }

  const player = snap.docs[0].data() as PlayerAdminDoc;
  const cookieToken = req.cookies.get(DEVICE_SESSION_COOKIE_NAME)?.value;
  const binding = verifyDeviceSessionBinding({
    cookieToken,
    storedSessionHash: player.activeSessionHash ?? null,
  });

  if (!binding.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: binding.message, code: binding.code },
        { status: 401 }
      ),
    };
  }

  return { ok: true, user: auth.user, player };
}

export function getAllowedAdminEmails(): Set<string> {
  const raw = process.env.ADMIN_ALLOWED_EMAILS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export async function verifyAdminAuth(
  req: NextRequest | Request
): Promise<{ ok: true; user: VerifiedUser } | { ok: false; response: NextResponse }> {
  const authResult = await verifyFirebaseUser(req);
  if (!authResult.ok) return authResult;

  const { user } = authResult;
  if (user.isAnonymous) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Admin email/password authentication required.' },
        { status: 403 }
      ),
    };
  }

  const allowed = getAllowedAdminEmails();
  const hasAdminClaim = user.claims.admin === true || user.claims.role === 'admin';
  const emailAllowed = user.email ? allowed.has(user.email.toLowerCase()) : false;

  if (!hasAdminClaim && !emailAllowed) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            'Account is not authorized for Coordinator Control Tower. Add email to ADMIN_ALLOWED_EMAILS.',
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, user };
}

export function parseMarshalPins(): Map<string, string> {
  const map = new Map<string, string>();
  const raw = process.env.MARSHAL_PINS || '';
  if (!raw.trim()) return map;

  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0) {
      const id = trimmed.slice(0, colonIdx).trim().toUpperCase();
      const pin = trimmed.slice(colonIdx + 1).trim();
      if (id && pin) map.set(id, pin);
    } else {
      map.set('MARSHAL', trimmed);
    }
  }
  return map;
}

export function signMarshalSession(marshalId: string): string {
  const nowMs = Date.now();
  const payload: MarshalSession = {
    marshalId,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + 6 * 60 * 60 * 1000, // 6h event shift TTL
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyMarshalToken(token: string | undefined): MarshalSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as MarshalSession;
    if (!parsed.marshalId || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyMarshalOrAdminAuth(
  req: NextRequest
): Promise<
  | { ok: true; role: 'MARSHAL' | 'ADMIN'; actorId: string; actorLabel: string }
  | { ok: false; response: NextResponse }
> {
  const cookieToken = req.cookies.get(MARSHAL_COOKIE_NAME)?.value;
  const session = verifyMarshalToken(cookieToken);
  if (session) {
    return {
      ok: true,
      role: 'MARSHAL',
      actorId: session.marshalId,
      actorLabel: `Marshal ${session.marshalId}`,
    };
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const adminCheck = await verifyAdminAuth(req);
    if (adminCheck.ok) {
      return {
        ok: true,
        role: 'ADMIN',
        actorId: adminCheck.user.uid,
        actorLabel: adminCheck.user.email || 'Admin',
      };
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Marshal PIN authentication required.' },
      { status: 401 }
    ),
  };
}

// ==============================================================================
// LEAST-PRIVILEGE CASTER / MC SESSION AUTH (`/admin/cast` & `/api/cast/*`)
// CASTER cookies are NEVER accepted by `/api/admin/**` or `/api/marshal/**`!
// ==============================================================================

export const CASTER_COOKIE_NAME = 'blackout_caster_session';

export interface CasterSession {
  role: 'CASTER';
  issuedAtMs: number;
  expiresAtMs: number;
}

export function verifyCasterPin(candidatePin: string): {
  configured: boolean;
  valid: boolean;
} {
  const expectedHash = process.env.CASTER_PIN_HASH?.trim().toLowerCase() || '';
  const expectedPlain = process.env.CASTER_PIN?.trim() || '';
  if (!expectedHash && !expectedPlain) {
    return { configured: false, valid: false };
  }

  const trimmed = candidatePin.trim();
  if (expectedHash && /^[0-9a-f]{64}$/.test(expectedHash)) {
    const candidateHash = crypto.createHash('sha256').update(trimmed).digest('hex');
    return { configured: true, valid: timingSafeEqualStr(candidateHash, expectedHash) };
  }
  // Fail-closed in prod if only weak/plaintext dev fallback left? Allow non-empty env CASTER_PIN if explicitly set
  const hashA = crypto.createHash('sha256').update(trimmed).digest('hex');
  const hashB = crypto.createHash('sha256').update(expectedPlain).digest('hex');
  return { configured: true, valid: timingSafeEqualStr(hashA, hashB) };
}

export function signCasterSession(): string {
  const nowMs = Date.now();
  const payload: CasterSession = {
    role: 'CASTER',
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + 8 * 60 * 60 * 1000, // 8h fest broadcast TTL
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`caster:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyCasterToken(token: string | undefined): CasterSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`caster:${encoded}`)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as CasterSession;
    if (parsed.role !== 'CASTER' || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyCasterOrAdminAuth(
  req: NextRequest
): Promise<
  | { ok: true; role: 'CASTER' | 'ADMIN'; actorId: string; actorLabel: string }
  | { ok: false; response: NextResponse }
> {
  const cookieToken = req.cookies.get(CASTER_COOKIE_NAME)?.value;
  const caster = verifyCasterToken(cookieToken);
  if (caster) {
    return {
      ok: true,
      role: 'CASTER',
      actorId: 'caster',
      actorLabel: 'MC / Caster',
    };
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const adminCheck = await verifyAdminAuth(req);
    if (adminCheck.ok) {
      return {
        ok: true,
        role: 'ADMIN',
        actorId: adminCheck.user.uid,
        actorLabel: adminCheck.user.email || 'Admin',
      };
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Caster PIN or Admin authentication required.' },
      { status: 401 }
    ),
  };
}

// ==============================================================================
// LEAST-PRIVILEGE PASS DESK ROLE (`/marshal/passes` & `/api/passes/*`)
// DESK cookies receive 403 on `/api/admin/**`, `/api/marshal/**`, and `/api/play/**`!
// ==============================================================================

export const DESK_COOKIE_NAME = 'blackout_pass_desk_session';

export interface DeskSession {
  role: 'DESK';
  issuedAtMs: number;
  expiresAtMs: number;
}

export function verifyPassDeskPin(candidatePin: string): {
  configured: boolean;
  valid: boolean;
} {
  const expectedHash = getPassDeskPinHash();
  if (!expectedHash) {
    return { configured: false, valid: false };
  }
  const candidateHash = crypto.createHash('sha256').update(candidatePin.trim()).digest('hex');
  return { configured: true, valid: timingSafeEqualStr(candidateHash, expectedHash) };
}

export function signDeskSession(): string {
  const nowMs = Date.now();
  const payload: DeskSession = {
    role: 'DESK',
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + 8 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`desk:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyDeskToken(token: string | undefined): DeskSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`desk:${encoded}`)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as DeskSession;
    if (parsed.role !== 'DESK' || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyPassActorAuth(
  req: NextRequest
): Promise<
  | { ok: true; role: 'ADMIN' | 'MARSHAL' | 'DESK'; actorId: string; actorLabel: string }
  | { ok: false; response: NextResponse }
> {
  const deskCookie = req.cookies.get(DESK_COOKIE_NAME)?.value;
  if (verifyDeskToken(deskCookie)) {
    return {
      ok: true,
      role: 'DESK',
      actorId: 'pass-desk',
      actorLabel: 'Pass Desk',
    };
  }

  const marshalCookie = req.cookies.get(MARSHAL_COOKIE_NAME)?.value;
  const marshal = verifyMarshalToken(marshalCookie);
  if (marshal) {
    return {
      ok: true,
      role: 'MARSHAL',
      actorId: marshal.marshalId,
      actorLabel: `Marshal ${marshal.marshalId}`,
    };
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const adminCheck = await verifyAdminAuth(req);
    if (adminCheck.ok) {
      return {
        ok: true,
        role: 'ADMIN',
        actorId: adminCheck.user.uid,
        actorLabel: adminCheck.user.email || 'Admin',
      };
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Pass Desk PIN, Marshal PIN, or Admin authentication required.' },
      { status: 401 }
    ),
  };
}

// ==============================================================================
// LEAST-PRIVILEGE PHOTO REVIEWER ROLE (`/marshal/reviews` & `/api/review/**`)
// REVIEWER cookies receive 403 on `/api/admin/**`, `/api/play/**`, `/api/passes/**`!
// ==============================================================================

export const REVIEWER_COOKIE_NAME = 'blackout_reviewer_session';

export interface ReviewerSession {
  role: 'REVIEWER';
  issuedAtMs: number;
  expiresAtMs: number;
}

export function verifyReviewerPin(candidatePin: string): {
  configured: boolean;
  valid: boolean;
} {
  const expectedHash = getReviewerPinHash();
  if (!expectedHash) {
    return { configured: false, valid: false };
  }
  const candidateHash = crypto.createHash('sha256').update(candidatePin.trim()).digest('hex');
  return { configured: true, valid: timingSafeEqualStr(candidateHash, expectedHash) };
}

export function signReviewerSession(): string {
  const nowMs = Date.now();
  const payload: ReviewerSession = {
    role: 'REVIEWER',
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + 8 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`reviewer:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyReviewerToken(token: string | undefined): ReviewerSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`reviewer:${encoded}`)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as ReviewerSession;
    if (parsed.role !== 'REVIEWER' || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyReviewerActorAuth(
  req: NextRequest
): Promise<
  | { ok: true; role: 'ADMIN' | 'MARSHAL' | 'REVIEWER'; actorId: string; actorLabel: string }
  | { ok: false; response: NextResponse }
> {
  const revCookie = req.cookies.get(REVIEWER_COOKIE_NAME)?.value;
  if (verifyReviewerToken(revCookie)) {
    return {
      ok: true,
      role: 'REVIEWER',
      actorId: 'reviewer-desk',
      actorLabel: 'Photo Reviewer',
    };
  }

  const marshalCookie = req.cookies.get(MARSHAL_COOKIE_NAME)?.value;
  const marshal = verifyMarshalToken(marshalCookie);
  if (marshal) {
    return {
      ok: true,
      role: 'MARSHAL',
      actorId: marshal.marshalId,
      actorLabel: `Marshal ${marshal.marshalId}`,
    };
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const adminCheck = await verifyAdminAuth(req);
    if (adminCheck.ok) {
      return {
        ok: true,
        role: 'ADMIN',
        actorId: adminCheck.user.uid,
        actorLabel: adminCheck.user.email || 'Admin',
      };
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Photo Reviewer PIN, Marshal PIN, or Admin authentication required.' },
      { status: 401 }
    ),
  };
}
