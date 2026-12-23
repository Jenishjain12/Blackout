import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminRestrictPlayerSchema } from '@/lib/validation';
import {
  applyRedZoneLock,
  eliminateForRedZone,
  releaseRedZoneLock,
} from '@/lib/gps-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminRestrictPlayerSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid restriction payload.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const nowMs = Date.now();

  if (parsed.data.action === 'RESTRICT') {
    await applyRedZoneLock({
      playerId: id,
      restriction: {
        zoneId: 'ADMIN_MANUAL',
        zoneName: parsed.data.zoneName || 'Manual Admin Restriction',
        triggeredAtMs: nowMs,
        triggerSource: 'ADMIN_MANUAL',
        accuracyMeters: 0,
        appealStatus: 'NONE',
      },
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      nowMs,
    });
    return NextResponse.json({ ok: true, message: 'Player restricted and put on hold.' });
  }

  if (parsed.data.action === 'RELEASE') {
    const res = await releaseRedZoneLock({
      playerId: id,
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      note: parsed.data.reason || 'Released by Admin.',
      nowMs,
    });
    if (!res.ok) return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
    return NextResponse.json({ ok: true, message: `${res.displayName} released back into play.` });
  }

  const elim = await eliminateForRedZone({
    playerId: id,
    zoneName: parsed.data.zoneName || 'Red Zone Violation',
    triggerSource: 'ADMIN_MANUAL',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    nowMs,
  });
  if (!elim.ok) {
    return NextResponse.json({ error: 'Player is not active in the loop.' }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    message: `${elim.displayName} eliminated & loop bridged cleanly.`,
  });
}
