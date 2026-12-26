import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { sweepExpiredLiveness } from '@/lib/liveness-watchdog';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const result = await sweepExpiredLiveness({
    triggerSource: 'ADMIN_MANUAL',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
  });

  return NextResponse.json({
    ok: true,
    ...result,
    message: result.skippedReason
      ? `Sweep skipped (${result.skippedReason}).`
      : result.flagged > 0
        ? `Flagged ${result.flagged} player(s) for review (PREVIEW_CONFIRM mode).`
        : result.swept > 0
          ? `Eliminated ${result.swept} expired player(s): ${result.eliminatedNames.join(', ')}.`
          : 'All alive players are within their recovery window.',
  });
}
