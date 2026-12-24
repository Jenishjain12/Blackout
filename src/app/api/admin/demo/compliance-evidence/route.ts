import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { MAX_BODY_BYTES_EVIDENCE, readBoundedJson } from '@/lib/http-security';
import { complianceEvidenceSchema } from '@/lib/validation';
import { createMarshalSpotFlag } from '@/lib/compliance-service';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Demo Mode endpoint that accepts a procedural client-rendered synthetic
 * back-QR silhouette card (zero real person) and creates a demo compliance report.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json(
      { error: 'Demo mode is disabled in production.' },
      { status: 403 }
    );
  }

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, MAX_BODY_BYTES_EVIDENCE);
  if (!bodyRes.ok) return bodyRes.response;

  const evRaw = (bodyRes.body as { evidence?: unknown })?.evidence;
  const parsedEv = complianceEvidenceSchema.safeParse(evRaw);
  if (!parsedEv.success) {
    return NextResponse.json(
      { error: 'Invalid synthetic demo image payload.' },
      { status: 400 }
    );
  }

  const demoSnap = await getAdminDb()
    .collection('players_admin')
    .where('isDemo', '==', true)
    .where('status', '==', 'ALIVE')
    .limit(1)
    .get();

  if (demoSnap.empty) {
    return NextResponse.json(
      { error: 'Seed demo players first before creating a demo evidence report.' },
      { status: 400 }
    );
  }

  const target = demoSnap.docs[0].data() as PlayerAdminDoc;
  const res = await createMarshalSpotFlag({
    playerId: target.playerId,
    reason: 'BACK_QR_COVERED_OR_BAG',
    sectorId: target.lastSectorId,
    note: 'DEMO: Procedural synthetic back-QR violation silhouette attached (no real person).',
    issueImmediateWarning: false,
    evidence: { ...parsedEv.data, captureSource: 'DEMO_SYNTHETIC' },
    allowDemoSynthetic: true,
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin Demo',
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.message }, { status: res.httpStatus });
  }

  return NextResponse.json({
    ok: true,
    reportId: res.reportId,
    message: 'Demo compliance report with synthetic silhouette photo added to Compliance tab!',
  });
}
