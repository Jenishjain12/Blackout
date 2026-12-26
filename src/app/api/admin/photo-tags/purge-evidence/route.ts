import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { purgePhotoTagEvidence } from '@/lib/photo-tag-service';
import { writeAuditLog } from '@/lib/server-game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const deletedCount = await purgePhotoTagEvidence();
  await writeAuditLog({
    action: 'PHOTO_TAG_EVIDENCE_PURGED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { deletedCount },
  });

  return NextResponse.json({
    ok: true,
    deletedCount,
    message: `Purged ${deletedCount} photo-tag image blob(s). Metadata & audit logs preserved.`,
  });
}
