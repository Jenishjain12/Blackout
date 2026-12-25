import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { adminSectorUpdateSchema } from '@/lib/validation';
import {
  addPublicEvent,
  getOrInitGameState,
  invalidateServerGameCaches,
  writeAuditLog,
} from '@/lib/server-game';
import type { SectorDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = adminSectorUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid sector update payload.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const state = await getOrInitGameState();
  const existingSnap = await db.collection('sectors').get();
  const prevById = new Map(
    existingSnap.docs.map((d) => [d.id, d.data() as SectorDoc])
  );

  const batch = db.batch();
  const statusChanges: string[] = [];

  for (const sector of parsed.data.sectors) {
    const prev = prevById.get(sector.id);
    if (prev && prev.status !== sector.status) {
      statusChanges.push(`${sector.name} → ${sector.status.replace('_', ' ')}`);
    }
    batch.set(
      db.collection('sectors').doc(sector.id),
      {
        ...sector,
        lastEliminationAtMs: prev?.lastEliminationAtMs ?? null,
      } satisfies SectorDoc,
      { merge: true }
    );
    // Keep checkpoint sector labels synced
    batch.set(
      db.collection('checkpoints').doc(`chk-${sector.id}`),
      {
        sectorName: sector.name,
        label: `${sector.name} Poster`,
      },
      { merge: true }
    );
  }
  await batch.commit();
  invalidateServerGameCaches();

  if (statusChanges.length > 0) {
    await addPublicEvent({
      type: 'SECTOR_CHANGE',
      message: `PERIMETER UPDATE: ${statusChanges.join(' • ')}`,
      attributionState: state.attributionMode,
    });
  }

  await writeAuditLog({
    action: 'SECTORS_UPDATED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { count: parsed.data.sectors.length, statusChanges },
  });

  return NextResponse.json({
    ok: true,
    changes: statusChanges,
    message:
      statusChanges.length > 0
        ? `Updated sectors: ${statusChanges.join(', ')}`
        : 'Sectors saved.',
  });
}
