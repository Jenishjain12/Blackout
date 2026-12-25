import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminGeoZoneSchema } from '@/lib/validation';
import { computeBbox } from '@/lib/geofence';
import { getAllGeoZones, invalidateGpsConfigCaches } from '@/lib/gps-service';
import { writeAuditLog } from '@/lib/server-game';
import type { GeoZoneDoc } from '@/types/game';

export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const zones = await getAllGeoZones();
  return NextResponse.json({ ok: true, zones });
}

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, 128 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminGeoZoneSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid zone definition.' },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const ref = getAdminDb().collection('geo_zones').doc();
  const zone: GeoZoneDoc = {
    id: ref.id,
    name: parsed.data.name,
    shortCode: parsed.data.shortCode.toUpperCase(),
    type: parsed.data.type,
    polygon: parsed.data.polygon,
    bbox: computeBbox(parsed.data.polygon),
    linkedSectorId: parsed.data.linkedSectorId ?? null,
    active: parsed.data.active,
    enforcementOverride: parsed.data.enforcementOverride,
    yellowBufferEnabled: parsed.data.yellowBufferEnabled ?? true,
    yellowBufferMeters: parsed.data.yellowBufferMeters ?? null,
    yellowTimerSeconds: parsed.data.yellowTimerSeconds ?? null,
    isDemo: false,
    updatedAtMs: nowMs,
    updatedBy: auth.user.email || auth.user.uid,
  };

  await ref.set(zone);
  invalidateGpsConfigCaches();
  await writeAuditLog({
    action: 'GEO_ZONE_CREATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { zoneId: zone.id, name: zone.name, type: zone.type, vertices: zone.polygon.length },
  });

  return NextResponse.json({ ok: true, zone });
}
