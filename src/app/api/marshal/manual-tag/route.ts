import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { marshalManualTagSchema } from '@/lib/validation';
import { parseQrPayload } from '@/lib/qr-utils';
import { executeAtomicTag } from '@/lib/tag-transaction';

export async function POST(req: NextRequest) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = marshalManualTagSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid manual tag payload.' },
      { status: 400 }
    );
  }

  let code = parsed.data.targetVerificationCode.trim();
  if (code.includes(':')) {
    const qr = parseQrPayload(code);
    if (qr.kind === 'TAG') code = qr.token;
  }

  try {
    const result = await executeAtomicTag({
      hunterPlayerId: parsed.data.hunterPlayerId,
      method: 'MARSHAL_MANUAL',
      tokenOrCode: code,
      sectorId: parsed.data.sectorId ?? null,
      actorRole: auth.role,
      actorId: auth.actorId,
      actorLabel: auth.actorLabel,
      note: parsed.data.note || 'Offline/dead-phone fallback recorded by marshal',
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: result.httpStatus }
      );
    }

    return NextResponse.json(result);
  } catch (err) {
    console.error('[api/marshal/manual-tag]', err);
    return NextResponse.json({ error: 'Manual tag failed.' }, { status: 500 });
  }
}
