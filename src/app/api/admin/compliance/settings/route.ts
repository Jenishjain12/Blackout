import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { DEFAULT_COMPLIANCE_SETTINGS } from '@/lib/evidence-validator';
import { adminComplianceSettingsSchema } from '@/lib/validation';
import { gameStateRef, getOrInitGameState, writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminComplianceSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid compliance settings.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const gs = await getOrInitGameState();
  const nextSettings = {
    ...DEFAULT_COMPLIANCE_SETTINGS,
    ...(gs.complianceSettings ?? {}),
    ...parsed.data,
  };

  await gameStateRef().set(
    { complianceSettings: nextSettings, updatedAtMs: nowMs },
    { merge: true }
  );

  await writeAuditLog({
    action: 'COMPLIANCE_SETTINGS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: nextSettings,
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, complianceSettings: nextSettings });
}
