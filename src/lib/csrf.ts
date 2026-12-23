import { NextResponse, type NextRequest } from 'next/server';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defense-in-depth CSRF / Origin verification for all mutating API routes.
 * Matches `Origin` (or `Referer` fallback) strictly against `APP_ORIGIN` env
 * or the exact incoming request `Host` header (supporting Vercel preview URLs).
 */
export function verifySameOrigin(
  req: NextRequest | Request
): { ok: true } | { ok: false; response: NextResponse } {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    return { ok: true };
  }

  const originHeader = req.headers.get('origin');
  const refererHeader = req.headers.get('referer');
  const hostHeader = req.headers.get('x-forwarded-host') || req.headers.get('host');

  const sourceUrlRaw = originHeader || refererHeader;
  // Allow non-browser server-to-server requests that omit both Origin & Referer
  // (they still must pass Bearer token / httpOnly session checks inside the handler).
  if (!sourceUrlRaw) {
    return { ok: true };
  }

  let sourceHost = '';
  let sourceOrigin = '';
  try {
    const parsed = new URL(sourceUrlRaw);
    sourceHost = parsed.host.toLowerCase();
    sourceOrigin = parsed.origin.toLowerCase();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Cross-site request blocked (malformed origin).' },
        { status: 403 }
      ),
    };
  }

  const allowedOrigins = new Set<string>();
  const envOrigins = [
    process.env.APP_ORIGIN,
    process.env.NEXT_PUBLIC_APP_URL,
  ];
  for (const raw of envOrigins) {
    if (!raw) continue;
    try {
      allowedOrigins.add(new URL(raw).origin.toLowerCase());
    } catch {
      // ignore malformed env
    }
  }

  const hostLower = (hostHeader || '').split(',')[0].trim().toLowerCase();
  if (sourceOrigin && allowedOrigins.has(sourceOrigin)) {
    return { ok: true };
  }
  if (hostLower && sourceHost === hostLower) {
    return { ok: true };
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Cross-site request blocked.' },
      { status: 403 }
    ),
  };
}
