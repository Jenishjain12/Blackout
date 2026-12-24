import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import {
  buildEvidenceStreamHeaders,
  DEFAULT_COMPLIANCE_SETTINGS,
} from '@/lib/evidence-validator';
import { getOrInitGameState } from '@/lib/server-game';
import type { ComplianceEvidenceDoc, ComplianceReportDoc } from '@/types/game';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.length > 120) {
    return NextResponse.json({ error: 'Invalid report ID.' }, { status: 400 });
  }

  const db = getAdminDb();
  const [gs, reportSnap, evSnap] = await Promise.all([
    getOrInitGameState(),
    db.collection('compliance_reports').doc(id).get(),
    db.collection('compliance_evidence').doc(id).get(),
  ]);

  const cfg = {
    ...DEFAULT_COMPLIANCE_SETTINGS,
    ...(gs.complianceSettings ?? {}),
  };

  if (auth.role === 'MARSHAL') {
    if (!cfg.marshalCanViewEvidencePhotos) {
      return NextResponse.json(
        { error: 'Evidence photo viewing is disabled for Marshals.' },
        { status: 403 }
      );
    }
    if (!reportSnap.exists) {
      return NextResponse.json({ error: 'Report not found.' }, { status: 404 });
    }
    const report = reportSnap.data() as ComplianceReportDoc;
    if (report.status !== 'OPEN' && report.status !== 'WARNED') {
      return NextResponse.json(
        { error: 'Resolved compliance photos are restricted to Event Admins.' },
        { status: 403 }
      );
    }
  }

  if (!evSnap.exists) {
    return NextResponse.json(
      { error: 'No evidence photo found (missing or purged).' },
      { status: 404, headers: { 'Cache-Control': 'private, no-store, max-age=0' } }
    );
  }

  const doc = evSnap.data() as ComplianceEvidenceDoc;
  const buf = Buffer.from(doc.imageBase64, 'base64');

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: buildEvidenceStreamHeaders({
      reportId: doc.reportId,
      mimeType: doc.mimeType,
    }),
  });
}
