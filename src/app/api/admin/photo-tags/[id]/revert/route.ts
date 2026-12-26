import { NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { revertApprovedPhotoTag } from '@/lib/photo-tag-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const res = await revertApprovedPhotoTag({
    tagId: id,
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.message }, { status: res.httpStatus });
  }
  return NextResponse.json(res);
}
