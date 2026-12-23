import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json(
      { error: 'Demo mode is disabled in production.' },
      { status: 403 }
    );
  }

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const nowMs = Date.now();
  const demoBurstUntilMs = nowMs + 120_000;

  await getAdminDb()
    .collection('cast_state')
    .doc('current')
    .set(
      {
        demoBurstUntilMs,
        lastComputedAtMs: 0,
      },
      { merge: true }
    );

  await writeAuditLog({
    action: 'DEMO_CASTER_BURST',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { demoBurstUntilMs },
  }).catch(() => undefined);

  return NextResponse.json({
    ok: true,
    demoBurstUntilMs,
    message: 'Tension Cue Burst active for 2 minutes on /admin/cast!',
  });
}
