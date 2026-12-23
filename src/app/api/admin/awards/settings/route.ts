import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminAwardsSettingsSchema } from '@/lib/validation';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminAwardsSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid awards settings.' },
      { status: 400 }
    );
  }

  await gameStateRef().set(
    { ...parsed.data, updatedAtMs: Date.now() },
    { merge: true }
  );

  await writeAuditLog({
    action: 'AWARDS_SETTINGS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: parsed.data as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, message: 'Awards & ceremony settings updated.' });
}
