import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { buildEvidenceStreamHeaders } from '@/lib/evidence-validator';
import { writeAuditLog } from '@/lib/server-game';
import type { ComplianceEvidenceDoc } from '@/types/game';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.length > 120) {
    return NextResponse.json({ error: 'Invalid report ID.' }, { status: 400 });
  }

  const snap = await getAdminDb().collection('compliance_evidence').doc(id).get();
  if (!snap.exists) {
    return NextResponse.json(
      { error: 'No evidence photo found (missing or purged).' },
      { status: 404, headers: { 'Cache-Control': 'private, no-store, max-age=0' } }
    );
  }

  const doc = snap.data() as ComplianceEvidenceDoc;
  const buf = Buffer.from(doc.imageBase64, 'base64');

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: buildEvidenceStreamHeaders({
      reportId: doc.reportId,
      mimeType: doc.mimeType,
    }),
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.length > 120) {
    return NextResponse.json({ error: 'Invalid report ID.' }, { status: 400 });
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const evRef = db.collection('compliance_evidence').doc(id);
  const reportRef = db.collection('compliance_reports').doc(id);

  const [evSnap, reportSnap] = await Promise.all([evRef.get(), reportRef.get()]);
  if (!evSnap.exists) {
    return NextResponse.json({ error: 'Evidence photo already deleted.' }, { status: 404 });
  }

  const batch = db.batch();
  batch.delete(evRef);
  if (reportSnap.exists) {
    batch.update(reportRef, {
      hasEvidencePhoto: false,
      evidencePurgedAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }
  await batch.commit();

  await writeAuditLog({
    action: 'COMPLIANCE_EVIDENCE_DELETED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { reportId: id },
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, reportId: id, purgedAtMs: nowMs });
}
