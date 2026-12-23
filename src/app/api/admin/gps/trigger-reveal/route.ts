import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminTriggerRevealSchema } from '@/lib/validation';
import { triggerGlobalRevealAndSweep } from '@/lib/gps-service';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let durationSeconds: number | undefined;
  const contentLength = Number(req.headers.get('content-length') || '0');
  if (contentLength > 0) {
    const bodyRes = await readBoundedJson(req);
    if (!bodyRes.ok) return bodyRes.response;
    const parsed = adminTriggerRevealSchema.safeParse(bodyRes.body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid reveal parameters.' }, { status: 400 });
    }
    durationSeconds = parsed.data.durationSeconds;
  }

  try {
    const summary = await triggerGlobalRevealAndSweep({
      triggeredBy: 'ADMIN_MANUAL',
      durationSeconds,
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
    });

    return NextResponse.json({
      ok: true,
      activeReveal: summary,
      message: `Global Reveal live (${summary.durationSeconds}s). ${summary.restrictedCount} restricted in Red Zones.`,
    });
  } catch (err) {
    console.error('[api/admin/gps/trigger-reveal]', err);
    return NextResponse.json({ error: 'Failed to trigger Global Reveal.' }, { status: 500 });
  }
}
