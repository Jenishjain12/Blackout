import { NextResponse } from 'next/server';

export const MAX_BODY_BYTES_DEFAULT = 16 * 1024; // 16 KB
export const MAX_BODY_BYTES_IMPORT = 256 * 1024; // 256 KB
export const MAX_BODY_BYTES_EVIDENCE = 384 * 1024; // 384 KB (compliance photo routes only)

/**
 * Safely parses JSON body while enforcing a hard byte-length cap against DoS payloads.
 */
export async function readBoundedJson(
  req: Request,
  maxBytes = MAX_BODY_BYTES_DEFAULT
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  const lenHeader = req.headers.get('content-length');
  if (lenHeader) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: `Payload too large (max ${Math.round(maxBytes / 1024)} KB).` },
          { status: 413 }
        ),
      };
    }
  }

  let raw = '';
  try {
    raw = await req.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unable to read request body.' }, { status: 400 }),
    };
  }

  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `Payload too large (max ${Math.round(maxBytes / 1024)} KB).` },
        { status: 413 }
      ),
    };
  }

  if (!raw.trim()) {
    return { ok: true, body: {} };
  }

  try {
    return { ok: true, body: JSON.parse(raw) };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 }),
    };
  }
}
