import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { writeAuditLog } from '@/lib/server-game';

/**
 * Post-event Privacy Purge: deletes ALL blobs in `compliance_evidence` in chunks
 * of <= 400 (Firestore batch limit is 500 ops; 200 evidence + 200 report updates = 400).
 * Keeps anonymized decision audit records inside `compliance_reports`.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  let deletedCount = 0;

  try {
    while (true) {
      const snap = await db.collection('compliance_evidence').limit(200).get();
      if (snap.empty) break;

      const batch = db.batch();
      for (const d of snap.docs) {
        batch.delete(d.ref);
        const reportRef = db.collection('compliance_reports').doc(d.id);
        batch.set(
          reportRef,
          {
            hasEvidencePhoto: false,
            evidencePurgedAtMs: nowMs,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        deletedCount++;
      }
      await batch.commit();
      if (snap.size < 200) break;
    }

    await writeAuditLog({
      action: 'COMPLIANCE_EVIDENCE_PURGED_ALL',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { deletedCount },
    }).catch(() => undefined);

    return NextResponse.json({
      ok: true,
      deletedCount,
      message:
        deletedCount > 0
          ? `Purged ${deletedCount} confidential evidence photo(s). Audit records retained.`
          : 'No evidence photos stored to purge.',
    });
  } catch (err) {
    console.error('[api/admin/compliance/purge-evidence]', err);
    return NextResponse.json(
      { error: 'Failed to purge compliance evidence.' },
      { status: 500 }
    );
  }
}
