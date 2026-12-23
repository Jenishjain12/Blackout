import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminSafeZoneEliminateSchema } from '@/lib/validation';
import { eliminateForSafeZone } from '@/lib/safe-zone-service';
import type { GeoZoneDoc } from '@/types/game';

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

  const parsed = adminSafeZoneEliminateSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Select a Safe Zone.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  let zoneName = parsed.data.zoneId;
  const zSnap = await getAdminDb().collection('geo_zones').doc(parsed.data.zoneId).get();
  if (zSnap.exists) {
    zoneName = (zSnap.data() as GeoZoneDoc).name;
  }

  const res = await eliminateForSafeZone({
    playerId: id,
    zoneId: parsed.data.zoneId,
    zoneName,
    lat: null,
    lng: null,
    accuracyMeters: null,
    triggerSource: 'ADMIN_MANUAL',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    reasonNote: parsed.data.reason || 'Manually spotted inside off-limits Safe Zone.',
  });

  if (!res.ok) {
    return NextResponse.json({ error: 'Player is not active in the loop.' }, { status: 409 });
  }

  return NextResponse.json({
    ok: true,
    message: `${res.displayName} eliminated (Safe Zone Violation) & loop bridged cleanly.`,
  });
}
