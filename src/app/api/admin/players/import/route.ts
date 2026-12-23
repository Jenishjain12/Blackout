import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { adminImportPlayersSchema } from '@/lib/validation';
import {
  generateBackupCode,
  generateJoinCode,
  generateQrToken,
  hashBackupCode,
} from '@/lib/game-engine';
import {
  getNextBadgeNumber,
  recomputeAndUpdatePublicState,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = adminImportPlayersSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid player import data.' },
      { status: 400 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();

  try {
    const existingSnap = await db.collection('players_admin').get();
    const existingJoinCodes = new Set<string>();
    const existingBackupCodes = new Set<string>();
    for (const d of existingSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      existingJoinCodes.add(p.joinCode);
      existingBackupCodes.add(p.backupCode);
    }

    let nextBadgeNumber = await getNextBadgeNumber();
    const created: Array<{ playerId: string; displayName: string; joinCode: string; badgeNumber: number }> = [];

    let batch = db.batch();
    let opCount = 0;

    for (const entry of parsed.data.players) {
      const joinCode = generateJoinCode(existingJoinCodes);
      existingJoinCodes.add(joinCode);
      const backupCode = generateBackupCode(existingBackupCodes);
      existingBackupCodes.add(backupCode);

      const ref = db.collection('players_admin').doc();
      const doc: PlayerAdminDoc = {
        playerId: ref.id,
        badgeNumber: nextBadgeNumber++,
        uid: null,
        displayName: entry.displayName,
        rollOrRegNo: entry.rollOrRegNo || '',
        branch: entry.branch,
        year: entry.year,
        joinCode,
        status: parsed.data.autoCheckIn ? 'CHECKED_IN' : 'REGISTERED',
        rulesAcceptedAtMs: null,
        qrToken: generateQrToken(),
        backupCode,
        backupCodeHash: hashBackupCode(backupCode),
        targetId: null,
        hunterId: null,
        tagsCount: 0,
        lastTagAtMs: null,
        lastSectorId: null,
        lastCheckInWaveNumber: 0,
        isPingExposed: false,
        exposedAtMs: null,
        checkedInAtMs: parsed.data.autoCheckIn ? nowMs : null,
        eliminatedAtMs: null,
        eliminatedById: null,
        eliminatedByName: null,
        eliminationMethod: null,
        eliminationSectorId: null,
        eliminationWaveNumber: null,
        eliminationEventId: null,
        failedCodeAttempts: 0,
        failedCodeWindowStartMs: 0,
        codeLockoutUntilMs: null,
        isDemo: false,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      batch.set(ref, doc);
      created.push({
        playerId: doc.playerId,
        displayName: doc.displayName,
        joinCode: doc.joinCode,
        badgeNumber: doc.badgeNumber,
      });
      opCount++;

      if (opCount >= 400) {
        await batch.commit();
        batch = db.batch();
        opCount = 0;
      }
    }

    if (opCount > 0) {
      await batch.commit();
    }

    await recomputeAndUpdatePublicState();
    await writeAuditLog({
      action: 'PLAYERS_IMPORTED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { count: created.length, autoCheckIn: parsed.data.autoCheckIn },
    });

    return NextResponse.json({
      ok: true,
      importedCount: created.length,
      players: created,
    });
  } catch (err) {
    console.error('[api/admin/players/import]', err);
    return NextResponse.json({ error: 'Failed to import players.' }, { status: 500 });
  }
}
