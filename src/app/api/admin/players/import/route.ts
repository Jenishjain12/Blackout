import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminImportPlayersSchema } from '@/lib/validation';
import {
  formatPublicCode,
  generateBackupCode,
  generateJoinCode,
  generateQrToken,
  hashBackupCode,
} from '@/lib/game-engine';
import { createPassTokenBundle } from '@/lib/pass-engine';
import {
  getNextBadgeNumber,
  recomputeAndUpdatePublicState,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req, 256 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminImportPlayersSchema.safeParse(bodyRes.body);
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
      const badgeNumber = nextBadgeNumber++;
      const doc: PlayerAdminDoc = {
        playerId: ref.id,
        badgeNumber,
        publicCode: formatPublicCode(badgeNumber),
        badgeVersion: 1,
        revokedTokenHashes: [],
        deviceResetCount: 0,
        ineligibleForTopHunter: false,
        consecutiveMissedWaves: 0,
        autoDqPending: false,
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
        ...createPassTokenBundle(),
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
