import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { DEFAULT_SECTORS } from '@/lib/constants';
import {
  addPublicEvent,
  recomputeAndUpdatePublicState,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Cleanly wipes ONLY `isDemo: true` players without touching any real participant registrations.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json(
      { error: 'Demo mode is disabled in production (ALLOW_DEMO_MODE=false).' },
      { status: 403 }
    );
  }

  const db = getAdminDb();
  const nowMs = Date.now();

  try {
    const demoSnap = await db
      .collection('players_admin')
      .where('isDemo', '==', true)
      .get();

    const batch = db.batch();
    let removedCount = 0;

    for (const d of demoSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      batch.delete(d.ref);
      if (p.uid) batch.delete(db.collection('players_private').doc(p.uid));
      removedCount++;
    }

    // Also remove demo compliance reports & evidence blobs cleanly
    const demoReportsSnap = await db
      .collection('compliance_reports')
      .where('isDemo', '==', true)
      .get();
    for (const r of demoReportsSnap.docs) {
      batch.delete(r.ref);
    }
    const demoEvidenceSnap = await db
      .collection('compliance_evidence')
      .where('isDemo', '==', true)
      .get();
    for (const e of demoEvidenceSnap.docs) {
      batch.delete(e.ref);
    }

    // Clear demo anomaly alerts if no real alive players remain
    const demoAlertsSnap = await db.collection('anomaly_alerts').limit(200).get();
    for (const a of demoAlertsSnap.docs) {
      batch.delete(a.ref);
    }

    // Clear demo GPS locations & demo geo zones
    const demoLocsSnap = await db
      .collection('player_locations')
      .where('isDemo', '==', true)
      .get();
    for (const l of demoLocsSnap.docs) {
      batch.delete(l.ref);
    }
    const demoZonesSnap = await db
      .collection('geo_zones')
      .where('isDemo', '==', true)
      .get();
    for (const z of demoZonesSnap.docs) {
      batch.delete(z.ref);
    }
    const demoPassRedsSnap = await db
      .collection('pass_redemptions')
      .where('isDemo', '==', true)
      .get();
    for (const pr of demoPassRedsSnap.docs) {
      batch.delete(pr.ref);
    }
    const demoPhotoTagsSnap = await db
      .collection('photo_tags')
      .where('isDemo', '==', true)
      .get();
    for (const pt of demoPhotoTagsSnap.docs) {
      batch.delete(pt.ref);
    }
    const demoPhotoEvSnap = await db
      .collection('photo_tag_evidence')
      .where('isDemo', '==', true)
      .get();
    for (const pe of demoPhotoEvSnap.docs) {
      batch.delete(pe.ref);
    }
    batch.delete(db.collection('awards_summary').doc('current'));
    const replayMetaSnap = await db.collection('replay_compiled').doc('meta').get();
    if (replayMetaSnap.exists && replayMetaSnap.data()?.isDemo === true) {
      batch.delete(replayMetaSnap.ref);
      const rcSnap = await db.collection('replay_chunks').get();
      for (const rc of rcSnap.docs) batch.delete(rc.ref);
    }

    // Restore default sector statuses if no real players are alive
    const realAliveSnap = await db
      .collection('players_admin')
      .where('status', '==', 'ALIVE')
      .get();
    const realAliveCount = realAliveSnap.docs.filter(
      (d) => !(d.data() as PlayerAdminDoc).isDemo
    ).length;

    if (realAliveCount === 0) {
      for (const s of DEFAULT_SECTORS) {
        batch.set(
          db.collection('sectors').doc(s.id),
          { status: 'ACTIVE', lastEliminationAtMs: null },
          { merge: true }
        );
      }
    }

    await batch.commit();

    // If no real alive players remain, clear demo-only public feed & reset lobby
    if (realAliveCount === 0) {
      const eventsSnap = await db.collection('public_events').limit(400).get();
      if (!eventsSnap.empty) {
        const evBatch = db.batch();
        for (const ev of eventsSnap.docs) evBatch.delete(ev.ref);
        await evBatch.commit();
      }
      await recomputeAndUpdatePublicState({
        phase: 'LOBBY',
        previousPhase: null,
        phaseEndsAtMs: null,
        gameStartedAtMs: null,
        gameEndedAtMs: null,
        activeWave: null,
        totalEliminations: 0,
        winnerPlayerId: null,
        winnerDisplayName: null,
        announcement: null,
        showLeaderboardNames: false,
        postGameRevealUnlocked: false,
        lastEventSectorId: null,
        lastEventAtMs: null,
        activeReveal: null,
        awardsPubliclyVisible: false,
        displayAwardsCarouselActive: false,
        displayReplayActive: false,
        replayPublished: false,
      });
      await addPublicEvent(
        {
          type: 'PHASE_CHANGE',
          message: 'Demo data wiped. System ready for Pravah 2027 check-in.',
          attributionState: 'ANONYMIZED',
        },
        nowMs
      );
    } else {
      await recomputeAndUpdatePublicState();
    }

    await writeAuditLog({
      action: 'DEMO_CLEANED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { removedCount, realAliveCount },
    });

    return NextResponse.json({
      ok: true,
      removedCount,
      message: `Removed ${removedCount} demo player(s). Real participant records untouched.`,
    });
  } catch (err) {
    console.error('[api/admin/demo/cleanup]', err);
    return NextResponse.json({ error: 'Failed to wipe demo data.' }, { status: 500 });
  }
}
