import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { DEMO_PERSONAS } from '@/lib/constants';
import {
  buildClosedLoop,
  formatPublicCode,
  generateBackupCode,
  generateJoinCode,
  generateQrToken,
  hashBackupCode,
} from '@/lib/game-engine';
import { createPassTokenBundle } from '@/lib/pass-engine';
import {
  addPublicEvent,
  ensureDefaultSectorsAndCheckpoints,
  getNextBadgeNumber,
  recomputeAndUpdatePublicState,
  writeAuditLog,
} from '@/lib/server-game';
import { computeBbox } from '@/lib/geofence';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import type { GeoZoneDoc, PlayerAdminDoc, PlayerLocationDoc } from '@/types/game';

/**
 * Committee Demo Simulator: Seeds 16 realistic SKIT student personas flagged `isDemo: true`,
 * assigns them to outdoor sectors, builds a verified closed Hamiltonian loop, and starts OPEN_HUNT.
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
    const sectors = await ensureDefaultSectorsAndCheckpoints();
    const existingSnap = await db.collection('players_admin').get();

    // Remove previous demo records first to keep idempotent
    const demoDeleteBatch = db.batch();
    const existingJoinCodes = new Set<string>();
    const existingBackupCodes = new Set<string>();
    for (const d of existingSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      if (p.isDemo) {
        demoDeleteBatch.delete(d.ref);
        if (p.uid) demoDeleteBatch.delete(db.collection('players_private').doc(p.uid));
      } else {
        existingJoinCodes.add(p.joinCode);
        existingBackupCodes.add(p.backupCode);
      }
    }
    await demoDeleteBatch.commit();

    const startBadge = await getNextBadgeNumber();
    const createdPlayers: PlayerAdminDoc[] = [];

    for (let i = 0; i < DEMO_PERSONAS.length; i++) {
      const persona = DEMO_PERSONAS[i];
      const joinCode = generateJoinCode(existingJoinCodes);
      existingJoinCodes.add(joinCode);
      const backupCode = generateBackupCode(existingBackupCodes);
      existingBackupCodes.add(backupCode);

      const ref = db.collection('players_admin').doc();
      const sector = sectors[i % sectors.length];
      const passBundle = createPassTokenBundle();
      createdPlayers.push({
        playerId: ref.id,
        badgeNumber: startBadge + i,
        publicCode: formatPublicCode(startBadge + i),
        badgeVersion: 1,
        revokedTokenHashes: [],
        ...passBundle,
        deviceResetCount: 0,
        ineligibleForTopHunter: false,
        consecutiveMissedWaves: 0,
        autoDqPending: false,
        uid: null,
        displayName: persona.displayName,
        rollOrRegNo: persona.rollOrRegNo,
        branch: persona.branch,
        year: persona.year,
        joinCode,
        status: 'ALIVE',
        rulesAcceptedAtMs: nowMs,
        qrToken: generateQrToken(),
        backupCode,
        backupCodeHash: hashBackupCode(backupCode),
        targetId: null,
        hunterId: null,
        tagsCount: 0,
        lastTagAtMs: null,
        lastSectorId: sector?.id ?? null,
        lastCheckInWaveNumber: 0,
        isPingExposed: false,
        exposedAtMs: null,
        checkedInAtMs: nowMs,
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
        isDemo: true,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      });
    }

    const loop = buildClosedLoop(createdPlayers.map((p) => p.playerId));
    const loopMap = new Map(loop.map((a) => [a.playerId, a]));

    const gpsSettings = await getOrInitGpsSettings();
    const center = gpsSettings.campusCenter;

    // Sample demo RED_ZONE east of campusCenter (flagged isDemo: true)
    const demoZoneRef = db.collection('geo_zones').doc('demo-red-zone');
    const demoPolygon = [
      { lat: center.lat + 0.00025, lng: center.lng + 0.00035 },
      { lat: center.lat + 0.00075, lng: center.lng + 0.00035 },
      { lat: center.lat + 0.00075, lng: center.lng + 0.00085 },
      { lat: center.lat + 0.00025, lng: center.lng + 0.00085 },
    ];
    const demoRedZone: GeoZoneDoc = {
      id: 'demo-red-zone',
      name: '[DEMO] Restricted Exam Block',
      shortCode: 'EXAM',
      type: 'RED_ZONE',
      polygon: demoPolygon,
      bbox: computeBbox(demoPolygon),
      linkedSectorId: null,
      active: true,
      enforcementOverride: 'DEFAULT',
      isDemo: true,
      updatedAtMs: nowMs,
      updatedBy: auth.user.email || 'Demo',
    };

    const batch = db.batch();
    batch.set(demoZoneRef, demoRedZone);

    for (let i = 0; i < createdPlayers.length; i++) {
      const p = createdPlayers[i];
      const assign = loopMap.get(p.playerId)!;
      // Seed realistic telemetry so "Compute & Publish Awards" populates all 6 slides immediately
      batch.set(db.collection('players_admin').doc(p.playerId), {
        ...p,
        targetId: assign.targetId,
        hunterId: assign.hunterId,
        tagsCount: i === 2 ? 4 : i === 3 ? 2 : i === 4 ? 1 : 0,
        lastTagAtMs: i <= 4 ? nowMs - (5 - i) * 60_000 : null,
        totalDistanceMeters: 800 + i * 280,
        wavesSurvivedCount: Math.min(6, 2 + (i % 5)),
        maxGhostWaveStreak: i === 5 ? 5 : i === 6 ? 4 : i % 3,
        ghostWaveStreak: i === 5 ? 5 : i % 2,
        ghostTotalWaves: i === 5 ? 5 : 2 + (i % 3),
        closestHunterApproach:
          i === 7 || i === 8
            ? {
                meters: i === 7 ? 3.8 : 6.4,
                waveNumber: 2,
                hunterId: assign.hunterId!,
                sectorName: 'Canteen Outskirts',
                atMs: nowMs - 120_000,
              }
            : null,
        fastestWaveTagSeconds: i === 9 ? 11.4 : i === 2 ? 18.2 : null,
        fastestWaveTagNumber: i === 9 || i === 2 ? 2 : null,
      });

      // Place 2 demo players (idx 0, 1) intentionally inside the demo Red Zone
      const angle = (i / createdPlayers.length) * Math.PI * 2;
      const insideRed = i === 0 || i === 1;
      const lat = insideRed
        ? center.lat + 0.00045 + i * 0.0001
        : center.lat + Math.sin(angle) * 0.0007;
      const lng = insideRed
        ? center.lng + 0.00055 + i * 0.00008
        : center.lng + Math.cos(angle) * 0.0009;

      const locDoc: PlayerLocationDoc = {
        playerId: p.playerId,
        lat,
        lng,
        accuracyMeters: 8,
        headingDeg: 0,
        speedMps: 0.8,
        clientTimestampMs: nowMs,
        serverUpdatedAtMs: nowMs,
        insideZoneIds: insideRed ? ['demo-red-zone'] : [],
        insideSafeZoneIds: [],
        consecutiveRedZoneHits: insideRed ? 1 : 0,
        firstEnteredRedZoneAtMs: insideRed ? nowMs : null,
        consecutiveSafeHits: insideRed ? 0 : 2,
        lastAccuracyAccepted: true,
        lastDistanceJumpMeters: 0,
        lastSpeedMps: 0,
        gpsStatus: 'OK',
        isDemo: true,
      };
      batch.set(db.collection('player_locations').doc(p.playerId), locDoc);
    }
    await batch.commit();

    const updatedState = await recomputeAndUpdatePublicState({
      phase: 'OPEN_HUNT',
      previousPhase: null,
      phaseStartedAtMs: nowMs,
      phaseEndsAtMs: nowMs + 180 * 60 * 1000,
      gameStartedAtMs: nowMs,
      gameEndedAtMs: null,
      winnerPlayerId: null,
      winnerDisplayName: null,
      activeWave: null,
      showLeaderboardNames: true,
      postGameRevealUnlocked: false,
    });

    await addPublicEvent(
      {
        type: 'PHASE_CHANGE',
        message: 'DEMO SIMULATION LIVE — 16 operatives armed inside a verified closed loop.',
        attributionState: updatedState.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'DEMO_SEEDED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: { count: createdPlayers.length },
    });

    return NextResponse.json({
      ok: true,
      seededCount: createdPlayers.length,
      message: 'Seeded 16 demo players and launched OPEN HUNT. Open /display in a new tab to preview!',
    });
  } catch (err) {
    console.error('[api/admin/demo/seed]', err);
    return NextResponse.json({ error: 'Failed to seed demo simulation.' }, { status: 500 });
  }
}
