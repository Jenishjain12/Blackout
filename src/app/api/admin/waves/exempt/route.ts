import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminWaveExemptionSchema } from '@/lib/validation';
import { writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminWaveExemptionSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid exemption payload.' },
      { status: 400 }
    );
  }

  const ref = getAdminDb().collection('players_admin').doc(parsed.data.playerId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Player not found.' }, { status: 404 });
  }

  await ref.update({
    waveExemptUntilWaveNumber: parsed.data.exemptUntilWaveNumber,
    autoDqPending: false,
    updatedAtMs: Date.now(),
  });

  await writeAuditLog({
    action: 'WAVE_EXEMPTION_SET',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    subjectPlayerId: parsed.data.playerId,
    metadata: {
      exemptUntilWaveNumber: parsed.data.exemptUntilWaveNumber,
      note: parsed.data.note || null,
    },
  });

  return NextResponse.json({
    ok: true,
    message:
      parsed.data.exemptUntilWaveNumber !== null
        ? `Wave exemption granted through Wave ${parsed.data.exemptUntilWaveNumber}.`
        : 'Wave exemption cleared.',
  });
}
