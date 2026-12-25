import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminGeoZonePatchSchema } from '@/lib/validation';
import { computeBbox } from '@/lib/geofence';
import { invalidateGpsConfigCaches } from '@/lib/gps-service';
import { writeAuditLog } from '@/lib/server-game';
import type { GeoZoneDoc } from '@/types/game';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, 128 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminGeoZonePatchSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid zone patch.' },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const ref = getAdminDb().collection('geo_zones').doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Zone not found.' }, { status: 404 });
  }

  const existing = snap.data() as GeoZoneDoc;
  const nextPolygon = parsed.data.polygon ?? existing.polygon;
  const updated: GeoZoneDoc = {
    ...existing,
    ...parsed.data,
    shortCode: (parsed.data.shortCode ?? existing.shortCode).toUpperCase(),
    polygon: nextPolygon,
    bbox: computeBbox(nextPolygon),
    updatedAtMs: Date.now(),
    updatedBy: auth.user.email || auth.user.uid,
  };

  await ref.set(updated);
  invalidateGpsConfigCaches();
  await writeAuditLog({
    action: 'GEO_ZONE_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { zoneId: id, name: updated.name, active: updated.active, type: updated.type },
  });

  return NextResponse.json({ ok: true, zone: updated });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const ref = getAdminDb().collection('geo_zones').doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Zone not found.' }, { status: 404 });
  }
  await ref.delete();
  invalidateGpsConfigCaches();
  await writeAuditLog({
    action: 'GEO_ZONE_DELETED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { zoneId: id },
  });

  return NextResponse.json({ ok: true, deletedId: id });
}
