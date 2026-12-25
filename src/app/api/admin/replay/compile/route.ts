import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { formatPublicCode } from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import { getAllGeoZones, getOrInitGpsSettings } from '@/lib/gps-service';
import { chunkReplayTracks, computeReplayBounds } from '@/lib/replay-compiler';
import { getOrInitGameState, writeAuditLog } from '@/lib/server-game';
import type {
  AuditLogDoc,
  AwardsSummaryDoc,
  PlayerAdminDoc,
  ReplayEvent,
  ReplayMetaDoc,
  ReplayPhaseMark,
  ReplayPlayerSummary,
  ReplayTrack,
  ReplayWaveSnapshot,
  ReplayZoneSnapshot,
  WaveDoc,
} from '@/types/game';

/**
 * Compiles raw `player_locations`, `players_admin`, `geo_zones`, `waves`, and `audit_log`
 * into read-optimized `replay_compiled/meta` + `replay_chunks/*` (< 500 KB each).
 * Strips ALL secrets: zero uid, playerId, qrToken, backupCode, claimCode, hunterId, rollOrRegNo.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const [gs, settings, playersSnap, locs, zones, wavesSnap, logsSnap, awardsSnap] =
    await Promise.all([
      getOrInitGameState(),
      getOrInitGpsSettings(),
      db.collection('players_admin').get(),
      getLocationStore().getAllLiveLocationsWithTrails(),
      getAllGeoZones(),
      db.collection('waves').orderBy('waveNumber', 'asc').get(),
      db.collection('audit_log').orderBy('timestampMs', 'asc').limit(500).get(),
      db.collection('awards_summary').doc('current').get(),
    ]);

  const players = playersSnap.docs.map((d) => d.data() as PlayerAdminDoc);
  const locById = new Map(locs.map((l) => [l.playerId, l]));
  const awardsSummary = awardsSnap.exists ? (awardsSnap.data() as AwardsSummaryDoc) : null;

  const gameStartMs = gs.gameStartedAtMs ?? nowMs - 3600_000;
  const gameEndMs = gs.gameEndedAtMs ?? nowMs;
  const realDurationSec = Math.max(60, Math.round((gameEndMs - gameStartMs) / 1000));

  // Opaque ephemeral IDs ("P01", "P02", ...) — zero internal playerIds in replay docs!
  const ephemByPlayerId = new Map<string, string>();
  const playerById = new Map<string, PlayerAdminDoc>();
  const tracks: ReplayTrack[] = [];
  const playersSummary: ReplayPlayerSummary[] = [];
  let totalValidPoints = 0;

  players.forEach((p, idx) => {
    const ephemId = `P${String(idx + 1).padStart(2, '0')}`;
    ephemByPlayerId.set(p.playerId, ephemId);
    playerById.set(p.playerId, p);

    const loc = locById.get(p.playerId);
    const pts = loc?.replayTrail ?? [];
    totalValidPoints += pts.length;
    tracks.push({ ephemId, points: pts });

    playersSummary.push({
      ephemId,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      displayName: p.displayName,
      branch: p.branch,
      year: p.year,
      finalStatus: p.status,
      tagsCount: p.tagsCount,
      eliminatedAtSec: p.eliminatedAtMs
        ? Math.max(0, Math.round((p.eliminatedAtMs - gameStartMs) / 1000))
        : undefined,
      distanceKm: Math.round(((p.totalDistanceMeters ?? 0) / 1000) * 100) / 100,
      earnedBadge: p.microAwards?.[0],
    });
  });

  const waveSnaps: ReplayWaveSnapshot[] = wavesSnap.docs.map((d) => {
    const w = d.data() as WaveDoc;
    return {
      waveNumber: w.waveNumber,
      startOffsetSec: Math.max(0, Math.round((w.startedAtMs - gameStartMs) / 1000)),
      endOffsetSec: Math.max(0, Math.round(((w.closedAtMs ?? w.endsAtMs) - gameStartMs) / 1000)),
      requiresCheckpointScan: w.requiresCheckpointScan !== false,
    };
  });

  const events: ReplayEvent[] = [];
  const phaseMarks: ReplayPhaseMark[] = [{ phase: 'HEAD_START', offsetSec: 0 }];
  for (const d of logsSnap.docs) {
    const l = d.data() as AuditLogDoc;
    const offsetSec = Math.max(0, Math.round((l.timestampMs - gameStartMs) / 1000));
    if (offsetSec > realDurationSec + 60) continue;

    if (l.action === 'ELIMINATION') {
      const h = l.subjectPlayerId ? playerById.get(l.subjectPlayerId) : undefined;
      const t = l.targetPlayerId ? playerById.get(l.targetPlayerId) : undefined;
      const tLoc = l.targetPlayerId ? locById.get(l.targetPlayerId) : undefined;
      events.push({
        offsetSec,
        type: 'TAG',
        latE5: tLoc ? Math.round(tLoc.lat * 1e5) : undefined,
        lngE5: tLoc ? Math.round(tLoc.lng * 1e5) : undefined,
        primaryCode: h ? h.publicCode || formatPublicCode(h.badgeNumber) : undefined,
        secondaryCode: t ? t.publicCode || formatPublicCode(t.badgeNumber) : undefined,
        primaryName: h?.displayName,
        secondaryName: t?.displayName,
      });
    } else if (l.action === 'SAFE_ZONE_ELIMINATION') {
      const lat = typeof l.metadata?.lat === 'number' ? l.metadata.lat : undefined;
      const lng = typeof l.metadata?.lng === 'number' ? l.metadata.lng : undefined;
      const v = l.subjectPlayerId ? playerById.get(l.subjectPlayerId) : undefined;
      events.push({
        offsetSec,
        type: 'SAFE_ZONE_OUT',
        latE5: lat !== undefined ? Math.round(lat * 1e5) : undefined,
        lngE5: lng !== undefined ? Math.round(lng * 1e5) : undefined,
        primaryCode: v ? v.publicCode || formatPublicCode(v.badgeNumber) : undefined,
        primaryName: v?.displayName,
      });
    } else if (l.action === 'WAVE_STARTED') {
      events.push({
        offsetSec,
        type: 'WAVE_START',
        waveNumber: typeof l.metadata?.waveNumber === 'number' ? l.metadata.waveNumber : undefined,
      });
    } else if (l.action === 'WAVE_CLOSED') {
      events.push({
        offsetSec,
        type: 'WAVE_END',
        waveNumber: typeof l.metadata?.waveNumber === 'number' ? l.metadata.waveNumber : undefined,
      });
    }
  }

  // Fallback phase marks
  phaseMarks.push({ phase: 'OPEN_HUNT', offsetSec: Math.round(realDurationSec * 0.08) });
  if (realDurationSec > 600) {
    phaseMarks.push({ phase: 'SHRINKING_ZONE', offsetSec: Math.round(realDurationSec * 0.72) });
    phaseMarks.push({ phase: 'FINALE_1V1', offsetSec: Math.round(realDurationSec * 0.88) });
  }

  const zoneSnaps: ReplayZoneSnapshot[] = zones
    .filter((z) => z.active && z.polygon.length >= 3)
    .map((z) => ({
      id: z.id,
      name: z.name,
      shortCode: z.shortCode,
      type: z.type,
      effectiveEnforcement:
        z.type === 'RED_ZONE'
          ? 'RED_ZONE'
          : z.type === 'PLAY_BOUNDARY'
            ? 'PLAY_BOUNDARY'
            : z.enforcementOverride === 'NON_TAG_ONLY'
              ? 'NON_TAG_ONLY'
              : z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
                ? 'LOCK_UNTIL_RELEASE'
                : settings.safeZonePolicy ?? 'ELIMINATE_IMMEDIATELY',
      polygon: z.polygon,
    }));

  const bounds = computeReplayBounds(zones, tracks, settings.campusCenter);
  const chunks = chunkReplayTracks(tracks);

  const champId = gs.winnerPlayerId ?? awardsSummary?.awards.CHAMPION?.winnerPlayerId ?? null;
  const thId = gs.topHunterPlayerIds?.[0] ?? awardsSummary?.awards.TOP_HUNTER?.winnerPlayerId ?? null;
  const champDoc = champId ? playerById.get(champId) : undefined;
  const thDoc = thId ? playerById.get(thId) : undefined;

  const meta: ReplayMetaDoc = {
    compiledAtMs: nowMs,
    gameTitle: gs.title,
    eventLabel: gs.storyEventLabel || 'PRAVAH 2027 • SKIT JAIPUR',
    gameStartMs,
    gameEndMs,
    realDurationSec,
    targetPlaybackSec: 60,
    campusCenter: { lat: settings.campusCenter.lat, lng: settings.campusCenter.lng },
    bounds,
    chunkCount: chunks.length,
    zones: zoneSnaps,
    waves: waveSnaps,
    phaseMarks,
    events: events.sort((a, b) => a.offsetSec - b.offsetSec),
    playersSummary,
    winners: {
      champion: champDoc
        ? {
            ephemId: ephemByPlayerId.get(champDoc.playerId)!,
            publicCode: champDoc.publicCode || formatPublicCode(champDoc.badgeNumber),
            displayName: champDoc.displayName,
            tagsCount: champDoc.tagsCount,
          }
        : undefined,
      topHunter: thDoc
        ? {
            ephemId: ephemByPlayerId.get(thDoc.playerId)!,
            publicCode: thDoc.publicCode || formatPublicCode(thDoc.badgeNumber),
            displayName: thDoc.displayName,
            tagsCount: thDoc.tagsCount,
          }
        : undefined,
    },
    totalPlayers: players.length,
    totalValidPoints,
    totalEliminations: events.filter(
      (e) => e.type === 'TAG' || e.type === 'SAFE_ZONE_OUT' || e.type === 'RED_ZONE_OUT'
    ).length,
    totalWaves: waveSnaps.length,
    replayPrivacyMode: 'CALLSIGN_ONLY',
    replayPublished: false,
    isDemo: players.length > 0 && players.every((p) => p.isDemo),
  };

  // Clear old chunks then write new meta + chunks
  const oldChunks = await db.collection('replay_chunks').get();
  const batch = db.batch();
  for (const d of oldChunks.docs) batch.delete(d.ref);
  batch.set(db.collection('replay_compiled').doc('meta'), meta);
  for (const ch of chunks) {
    batch.set(db.collection('replay_chunks').doc(String(ch.chunkIndex)), ch);
  }
  await batch.commit();

  const approxSizeKb = Math.round(
    (JSON.stringify(meta).length + chunks.reduce((a, c) => a + JSON.stringify(c).length, 0)) / 1024
  );

  await writeAuditLog({
    action: 'REPLAY_COMPILED',
    actorRole: 'ADMIN',
    actorId: auth.user.uid,
    actorLabel: auth.user.email || 'Admin',
    metadata: { players: players.length, points: totalValidPoints, chunks: chunks.length, approxSizeKb },
  });

  return NextResponse.json({
    ok: true,
    stats: {
      players: players.length,
      points: totalValidPoints,
      chunks: chunks.length,
      approxSizeKb,
      events: events.length,
    },
    message: `Replay compiled: ${players.length} operatives, ${totalValidPoints} samples, ${approxSizeKb} KB across ${chunks.length} chunk(s).`,
  });
}
