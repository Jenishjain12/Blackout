import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { readBoundedJson } from '@/lib/http-security';
import { adminSettingsSchema } from '@/lib/validation';
import { formatPublicEliminationMessage } from '@/lib/game-engine';
import {
  recomputeAndUpdatePublicState,
  syncAllPlayersPrivate,
  writeAuditLog,
} from '@/lib/server-game';
import type { AuditLogDoc } from '@/types/game';

export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const bodyRes = await readBoundedJson(req);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = adminSettingsSchema.safeParse(bodyRes.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid settings payload.' },
      { status: 400 }
    );
  }

  try {
    const updatedState = await recomputeAndUpdatePublicState({
      ...(parsed.data.attributionMode !== undefined
        ? { attributionMode: parsed.data.attributionMode }
        : {}),
      ...(parsed.data.showLeaderboardNames !== undefined
        ? { showLeaderboardNames: parsed.data.showLeaderboardNames }
        : {}),
      ...(parsed.data.postGameRevealUnlocked !== undefined
        ? { postGameRevealUnlocked: parsed.data.postGameRevealUnlocked }
        : {}),
      ...(parsed.data.missedWaveActionMode !== undefined
        ? { missedWaveActionMode: parsed.data.missedWaveActionMode }
        : {}),
      ...(parsed.data.autoDqAfterMissedWaves !== undefined
        ? { autoDqAfterMissedWaves: parsed.data.autoDqAfterMissedWaves }
        : {}),
      ...(parsed.data.campusNatRelaxedIpLimits !== undefined
        ? { campusNatRelaxedIpLimits: parsed.data.campusNatRelaxedIpLimits }
        : {}),
      ...(parsed.data.finalConvergenceMinutes !== undefined
        ? { finalConvergenceMinutes: parsed.data.finalConvergenceMinutes }
        : {}),
      ...(parsed.data.pulseIntervalMinutes !== undefined
        ? { pulseIntervalMinutes: parsed.data.pulseIntervalMinutes }
        : {}),
      ...(parsed.data.safeZones !== undefined ? { safeZones: parsed.data.safeZones } : {}),
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.subtitle !== undefined ? { subtitle: parsed.data.subtitle } : {}),
    });

    // If post-game reveal is unlocked after ENDED (or attribution switched to FULL),
    // retroactively rewrite public_events messages from immutable audit_log safely!
    if (
      parsed.data.postGameRevealUnlocked === true &&
      updatedState.phase === 'ENDED'
    ) {
      const db = getAdminDb();
      const logsSnap = await db
        .collection('audit_log')
        .where('action', '==', 'ELIMINATION')
        .get();

      const batch = db.batch();
      let ops = 0;
      for (const d of logsSnap.docs) {
        const log = d.data() as AuditLogDoc;
        if (!log.publicEventId) continue;
        const hunterName = String(log.metadata?.hunterName || 'Unknown');
        const targetName = String(log.metadata?.targetName || 'Unknown');
        const sectorName =
          typeof log.metadata?.sectorName === 'string' ? log.metadata.sectorName : null;

        const msg = formatPublicEliminationMessage({
          hunterName,
          targetName,
          sectorName,
          attributionMode: 'FULL',
          gameEnded: true,
          postGameRevealUnlocked: true,
        });
        batch.set(
          db.collection('public_events').doc(log.publicEventId),
          { message: msg, attributionState: 'FULL' },
          { merge: true }
        );
        ops++;
        if (ops >= 400) break;
      }
      if (ops > 0) await batch.commit();
    }

    if (
      parsed.data.postGameRevealUnlocked !== undefined ||
      parsed.data.attributionMode !== undefined
    ) {
      await syncAllPlayersPrivate(updatedState);
    }

    await writeAuditLog({
      action: 'SETTINGS_UPDATED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: parsed.data,
    });

    return NextResponse.json({
      ok: true,
      gameState: updatedState,
      message: 'Settings saved and broadcast.',
    });
  } catch (err) {
    console.error('[api/admin/settings]', err);
    return NextResponse.json({ error: 'Failed to update settings.' }, { status: 500 });
  }
}
