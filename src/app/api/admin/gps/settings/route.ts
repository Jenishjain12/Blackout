import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminGpsSettingsSchema } from '@/lib/validation';
import {
  buildGpsPublicConfig,
  estimateFestDayGpsWrites,
  getOrInitGpsSettings,
  invalidateGpsConfigCaches,
} from '@/lib/gps-service';
import { gameStateRef, writeAuditLog } from '@/lib/server-game';
import type { GpsSettingsDoc } from '@/types/game';

export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const settings = await getOrInitGpsSettings();
  const quotaEstimate = estimateFestDayGpsWrites({
    playerCount: 100,
    hours: 4,
    preset: settings.trackingPreset,
  });

  return NextResponse.json({ ok: true, settings, quotaEstimate });
}

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminGpsSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid GPS settings.' },
      { status: 400 }
    );
  }

  const current = await getOrInitGpsSettings();
  const updated: GpsSettingsDoc = {
    ...current,
    ...parsed.data,
    updatedAtMs: Date.now(),
  };

  await getAdminDb().collection('gps_settings').doc('current').set(updated);
  await gameStateRef().set(
    {
      gpsPublicConfig: buildGpsPublicConfig(updated),
      updatedAtMs: updated.updatedAtMs,
    },
    { merge: true }
  );
  invalidateGpsConfigCaches();

  await writeAuditLog({
    action: 'GPS_SETTINGS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: parsed.data as Record<string, unknown>,
  });

  const quotaEstimate = estimateFestDayGpsWrites({
    playerCount: 100,
    hours: 4,
    preset: updated.trackingPreset,
  });

  return NextResponse.json({ ok: true, settings: updated, quotaEstimate });
}
