import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAdminAuth } from '@/lib/firebase-admin';
import { MARSHAL_COOKIE_NAME } from '@/lib/constants';
import { timingSafeEqualStr } from '@/lib/game-engine';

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

function getSessionSecret(): string {
  return process.env.SESSION_SECRET || 'blackout-session-secret-change-in-production';
}

function extractBearerToken(req: NextRequest | Request): string | null {
  const authHeader = req.headers.get('authorization') || req.headers.get('Authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function verifyFirebaseUser(
  req: NextRequest | Request
): Promise<{ ok: true; user: VerifiedUser } | { ok: false; response: NextResponse }> {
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
    expiresAtMs: nowMs + 12 * 60 * 60 * 1000, // 12h event shift
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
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
    .createHmac('sha256', getSessionSecret())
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
  // Check Marshal signed cookie first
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

  // Fallback: Admins can also operate marshal endpoints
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
