import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { purgeExpiredRateLimits } from '@/lib/rate-limit';
import { writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const deletedCount = await purgeExpiredRateLimits(400);
  await writeAuditLog({
    action: 'RATE_LIMITS_PURGED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { deletedCount },
  });

  return NextResponse.json({
    ok: true,
    deletedCount,
    message: `Purged ${deletedCount} expired rate-limit window(s).`,
  });
}
