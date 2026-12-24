import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import { sweepExpiredYellowZones } from '@/lib/yellow-zone-service';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const settings = await getOrInitGpsSettings();
  const res = await sweepExpiredYellowZones({
    settings,
    triggerSource: 'SWEEP',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
  });

  return NextResponse.json({
    ok: true,
    ...res,
    message:
      res.eliminatedCount > 0
        ? `Swept ${res.eliminatedCount} expired Yellow Zone timer(s).`
        : 'No expired Yellow Zone timers found.',
  });
}
