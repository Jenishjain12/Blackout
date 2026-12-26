import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyReviewerActorAuth } from '@/lib/auth';
import { buildEvidenceStreamHeaders } from '@/lib/evidence-validator';
import type { PhotoTagEvidenceDoc } from '@/types/game';

/**
 * Streams raw decoded bytes from `photo_tag_evidence/{id}` strictly to
 * authenticated `ADMIN` / `MARSHAL` / `REVIEWER` staff with hardened headers.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyReviewerActorAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const snap = await getAdminDb().collection('photo_tag_evidence').doc(id).get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'Photo evidence not found or purged.' }, { status: 404 });
  }
  const ev = snap.data() as PhotoTagEvidenceDoc;
  const buf = Buffer.from(ev.imageBase64, 'base64');

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: buildEvidenceStreamHeaders({
      reportId: id,
      mimeType: ev.mimeType,
    }),
  });
}
