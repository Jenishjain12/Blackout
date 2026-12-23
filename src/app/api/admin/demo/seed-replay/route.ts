import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { DEMO_PERSONAS } from '@/lib/constants';
import { computeBbox } from '@/lib/geofence';
import { getOrInitGpsSettings } from '@/lib/gps-service';
import {
  chunkReplayTracks,
  computeReplayBounds,
  encodePoint,
  TRAIL_FLAG_ELIMINATED_HERE,
  TRAIL_FLAG_RESTRICTED,
  TRAIL_FLAG_TAG_SCORED,
  TRAIL_FLAG_WAVE_ACTIVE,
} from '@/lib/replay-compiler';
import { writeAuditLog } from '@/lib/server-game';
import type {
  EncodedTrailPoint,
  GeoZoneDoc,
  ReplayEvent,
  ReplayMetaDoc,
  ReplayPlayerSummary,
  ReplayTrack,
} from '@/types/game';

/**
 * Generates a rich, realistic 16-player synthetic ~3.5-hour match around `campusCenter`:
 *  - HEAD_START scatter
 *  - 3 Blackout Waves
 *  - 1 Red Zone lock, 1 Safe Zone violation
 *  - Nail-biting FINALE_1V1 chase converging toward Main Ground Hub
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json({ error: 'Demo mode disabled.' }, { status: 403 });
  }

  const db = getAdminDb();
  const settings = await getOrInitGpsSettings();
  const c = settings.campusCenter;
  const nowMs = Date.now();
  const realDur = 12_600; // 3.5 hours
  const startMs = nowMs - realDur * 1000;

  const waves = [
    { waveNumber: 1, startOffsetSec: 2200, endOffsetSec: 2440, requiresCheckpointScan: false },
    { waveNumber: 2, startOffsetSec: 5800, endOffsetSec: 6040, requiresCheckpointScan: false },
    { waveNumber: 3, startOffsetSec: 9400, endOffsetSec: 9640, requiresCheckpointScan: false },
  ];

  const redPoly = [
    { lat: c.lat + 0.0004, lng: c.lng + 0.00055 },
    { lat: c.lat + 0.0009, lng: c.lng + 0.00055 },
    { lat: c.lat + 0.0009, lng: c.lng + 0.0011 },
    { lat: c.lat + 0.0004, lng: c.lng + 0.0011 },
  ];
  const safePoly = [
    { lat: c.lat - 0.0008, lng: c.lng - 0.001 },
    { lat: c.lat - 0.00035, lng: c.lng - 0.001 },
    { lat: c.lat - 0.00035, lng: c.lng - 0.00045 },
    { lat: c.lat - 0.0008, lng: c.lng - 0.00045 },
  ];
  const boundaryPoly = [
    { lat: c.lat - 0.0013, lng: c.lng - 0.0016 },
    { lat: c.lat + 0.0013, lng: c.lng - 0.0016 },
    { lat: c.lat + 0.0013, lng: c.lng + 0.0016 },
    { lat: c.lat - 0.0013, lng: c.lng + 0.0016 },
  ];

  const zones: GeoZoneDoc[] = [
    {
      id: 'demo-boundary',
      name: 'SKIT Campus Perimeter',
      shortCode: 'PER',
      type: 'PLAY_BOUNDARY',
      polygon: boundaryPoly,
      bbox: computeBbox(boundaryPoly),
      linkedSectorId: null,
      active: true,
      enforcementOverride: 'DEFAULT',
      updatedAtMs: nowMs,
      updatedBy: 'demo',
    },
    {
      id: 'demo-red',
      name: 'Exam Block (Demo)',
      shortCode: 'EXM',
      type: 'RED_ZONE',
      polygon: redPoly,
      bbox: computeBbox(redPoly),
      linkedSectorId: null,
      active: true,
      enforcementOverride: 'DEFAULT',
      updatedAtMs: nowMs,
      updatedBy: 'demo',
    },
    {
      id: 'demo-safe',
      name: 'Gyandan Library (Demo)',
      shortCode: 'LIB',
      type: 'SAFE_ZONE',
      polygon: safePoly,
      bbox: computeBbox(safePoly),
      linkedSectorId: null,
      active: true,
      enforcementOverride: 'ELIMINATE_IMMEDIATELY',
      updatedAtMs: nowMs,
      updatedBy: 'demo',
    },
  ];

  const tracks: ReplayTrack[] = [];
  const playersSummary: ReplayPlayerSummary[] = [];
  const events: ReplayEvent[] = [];

  for (const wv of waves) {
    events.push({ offsetSec: wv.startOffsetSec, type: 'WAVE_START', waveNumber: wv.waveNumber });
    events.push({ offsetSec: wv.endOffsetSec, type: 'WAVE_END', waveNumber: wv.waveNumber });
  }

  for (let i = 0; i < 16; i++) {
    const persona = DEMO_PERSONAS[i];
    const ephemId = `P${String(i + 1).padStart(2, '0')}`;
    const publicCode = `BLK-${String(i + 1).padStart(3, '0')}`;
    const isChamp = i === 0;
    const isFinalist = i === 1;
    const isSafeZoneVictim = i === 4;
    const elimSec = isChamp
      ? undefined
      : isFinalist
        ? realDur - 120
        : 1200 + i * 680;

    const points: EncodedTrailPoint[] = [];
    const baseAngle = (i / 16) * Math.PI * 2;
    const stepCount = 90;
    for (let s = 0; s <= stepCount; s++) {
      const t = Math.round((s / stepCount) * realDur);
      if (elimSec !== undefined && t > elimSec) break;

      const prog = t / realDur;
      // Converge steadily toward hub as match shrinks
      const radiusLat = (1 - prog * 0.65) * 0.001 + Math.sin(s * 0.4 + i) * 0.00018;
      const radiusLng = (1 - prog * 0.65) * 0.0013 + Math.cos(s * 0.35 + i) * 0.00022;
      const ang = baseAngle + s * 0.09;

      let lat = c.lat + Math.sin(ang) * radiusLat;
      let lng = c.lng + Math.cos(ang) * radiusLng;
      let flags = 0;

      if (waves.some((wv) => t >= wv.startOffsetSec && t <= wv.endOffsetSec)) {
        flags |= TRAIL_FLAG_WAVE_ACTIVE;
      }
      if (i === 3 && t > 4200 && t < 4800) {
        lat = c.lat + 0.00065;
        lng = c.lng + 0.0008;
        flags |= TRAIL_FLAG_RESTRICTED;
      }
      if (isSafeZoneVictim && elimSec && t >= elimSec - 120) {
        lat = c.lat - 0.00058;
        lng = c.lng - 0.00072;
        flags |= TRAIL_FLAG_ELIMINATED_HERE;
      }
      if (isChamp && s % 20 === 0) flags |= TRAIL_FLAG_TAG_SCORED;

      points.push(encodePoint(t, lat, lng, flags));
    }

    tracks.push({ ephemId, points });
    const lastPt = points[points.length - 1];
    if (elimSec !== undefined && lastPt) {
      events.push({
        offsetSec: elimSec,
        type: isSafeZoneVictim ? 'SAFE_ZONE_OUT' : 'TAG',
        latE5: lastPt[1],
        lngE5: lastPt[2],
        primaryCode: isSafeZoneVictim ? publicCode : 'BLK-001',
        secondaryCode: isSafeZoneVictim ? undefined : publicCode,
        primaryName: isSafeZoneVictim ? persona.displayName : DEMO_PERSONAS[0].displayName,
        secondaryName: isSafeZoneVictim ? undefined : persona.displayName,
      });
    }

    playersSummary.push({
      ephemId,
      publicCode,
      displayName: persona.displayName,
      branch: persona.branch,
      year: persona.year,
      finalStatus: isChamp ? 'ALIVE' : isSafeZoneVictim ? 'DISQUALIFIED' : 'ELIMINATED',
      tagsCount: isChamp ? 5 : i === 2 ? 3 : i === 1 ? 2 : 0,
      eliminatedAtSec: elimSec,
      distanceKm: Math.round((1.8 + (i % 6) * 0.65) * 10) / 10,
      earnedBadge: isChamp ? 'CHAMPION' : undefined,
    });
  }

  events.sort((a, b) => a.offsetSec - b.offsetSec);
  const bounds = computeReplayBounds(zones, tracks, c);
  const chunks = chunkReplayTracks(tracks);

  const meta: ReplayMetaDoc = {
    compiledAtMs: nowMs,
    gameTitle: 'BLACKOUT // PRAVAH 2027',
    eventLabel: 'PRAVAH 2027 • SKIT JAIPUR (DEMO)',
    gameStartMs: startMs,
    gameEndMs: nowMs,
    realDurationSec: realDur,
    targetPlaybackSec: 60,
    campusCenter: { lat: c.lat, lng: c.lng },
    bounds,
    chunkCount: chunks.length,
    zones: zones.map((z) => ({
      id: z.id,
      name: z.name,
      shortCode: z.shortCode,
      type: z.type,
      effectiveEnforcement:
        z.type === 'RED_ZONE'
          ? 'RED_ZONE'
          : z.type === 'PLAY_BOUNDARY'
            ? 'PLAY_BOUNDARY'
            : 'ELIMINATE_IMMEDIATELY',
      polygon: z.polygon,
    })),
    waves,
    phaseMarks: [
      { phase: 'HEAD_START', offsetSec: 0 },
      { phase: 'OPEN_HUNT', offsetSec: 900 },
      { phase: 'SHRINKING_ZONE', offsetSec: 9000 },
      { phase: 'FINALE_1V1', offsetSec: 11200 },
    ],
    events,
    playersSummary,
    winners: {
      champion: {
        ephemId: 'P01',
        publicCode: 'BLK-001',
        displayName: DEMO_PERSONAS[0].displayName,
        tagsCount: 5,
      },
      topHunter: {
        ephemId: 'P01',
        publicCode: 'BLK-001',
        displayName: DEMO_PERSONAS[0].displayName,
        tagsCount: 5,
      },
    },
    totalPlayers: 16,
    totalValidPoints: tracks.reduce((a, t) => a + t.points.length, 0),
    totalEliminations: 15,
    totalWaves: 3,
    replayPrivacyMode: 'FULL_NAMES',
    replayPublished: true,
    isDemo: true,
  };

  const oldChunks = await db.collection('replay_chunks').get();
  const batch = db.batch();
  for (const d of oldChunks.docs) batch.delete(d.ref);
  batch.set(db.collection('replay_compiled').doc('meta'), meta);
  for (const ch of chunks) {
    batch.set(db.collection('replay_chunks').doc(String(ch.chunkIndex)), ch);
  }
  await batch.commit();

  await writeAuditLog({
    action: 'DEMO_REPLAY_SEEDED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { players: 16, points: meta.totalValidPoints },
  });

  return NextResponse.json({
    ok: true,
    message: 'Seeded full 60s demo replay (16 operatives, 3 waves, Safe Zone out, FINALE 1v1)! Open Replay Studio to watch & export.',
  });
}
