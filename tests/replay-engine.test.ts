import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chunkReplayTracks,
  decodePoint,
  decimateTrailPreserveEvents,
  encodePoint,
  MAX_CHUNK_BYTES,
  sanitizeReplayForPrivacy,
  TRAIL_FLAG_ELIMINATED_HERE,
  TRAIL_FLAG_TAG_SCORED,
  TRAIL_FLAG_WAVE_ACTIVE,
  TRAIL_FLAG_WAVE_ANCHOR,
} from '@/lib/replay-compiler';
import {
  buildReplayTimeline,
  interpolateTrackAt,
  playbackToRealSec,
} from '@/lib/replay-timeline';
import { adminGpsPurgeSchema } from '@/lib/validation';
import type { EncodedTrailPoint, ReplayFullPayload, ReplayTrack } from '@/types/game';

describe('60-Second Cinematic Time-Lapse Replay Engine', () => {
  it('1. encodePoint / decodePoint preserves coords within ~1.5m and all bitmask flags', () => {
    const flags = TRAIL_FLAG_WAVE_ACTIVE | TRAIL_FLAG_TAG_SCORED | TRAIL_FLAG_ELIMINATED_HERE;
    const encoded = encodePoint(1234.4, 26.821234, 75.864321, flags);
    const decoded = decodePoint(encoded);
    expect(decoded.offsetSec).toBe(1234);
    expect(Math.abs(decoded.lat - 26.821234)).toBeLessThan(0.000015);
    expect(Math.abs(decoded.lng - 75.864321)).toBeLessThan(0.000015);
    expect(decoded.flags).toBe(flags);
  });

  it('2. decimates 500-point trail to <=360 while strictly preserving edge & critical event points', () => {
    const pts: EncodedTrailPoint[] = [];
    for (let i = 0; i < 500; i++) {
      let flags = 0;
      if (i === 100) flags = TRAIL_FLAG_TAG_SCORED;
      if (i === 250) flags = TRAIL_FLAG_WAVE_ANCHOR;
      if (i === 399) flags = TRAIL_FLAG_ELIMINATED_HERE;
      pts.push(encodePoint(i * 20, 26.82 + i * 0.00001, 75.86, flags));
    }
    const dec = decimateTrailPreserveEvents(pts, 360);
    expect(dec.length).toBeLessThanOrEqual(360);
    expect(dec[0]).toEqual(pts[0]);
    expect(dec[dec.length - 1]).toEqual(pts[pts.length - 1]);
    expect(dec.some((p) => p[0] === 100 * 20 && (p[3] & TRAIL_FLAG_TAG_SCORED) !== 0)).toBe(true);
    expect(dec.some((p) => p[0] === 250 * 20 && (p[3] & TRAIL_FLAG_WAVE_ANCHOR) !== 0)).toBe(true);
    expect(dec.some((p) => p[0] === 399 * 20 && (p[3] & TRAIL_FLAG_ELIMINATED_HERE) !== 0)).toBe(true);
  });

  it('3. splits 250 players × 300 points into chunks each strictly < 500 KB serialized JSON', () => {
    const tracks: ReplayTrack[] = [];
    for (let p = 0; p < 250; p++) {
      const points: EncodedTrailPoint[] = [];
      for (let i = 0; i < 300; i++) {
        points.push([i * 30, 2682000 + i, 7586000 + p, 0]);
      }
      tracks.push({ ephemId: `P${String(p + 1).padStart(3, '0')}`, points });
    }
    const chunks = chunkReplayTracks(tracks, MAX_CHUNK_BYTES);
    expect(chunks.length).toBeGreaterThan(1);
    for (const ch of chunks) {
      expect(JSON.stringify(ch).length).toBeLessThan(500_000);
    }
    expect(chunks.reduce((a, c) => a + c.tracks.length, 0)).toBe(250);
  });

  it('4. CINEMATIC_60S bounds (0->0, 60->realDur), monotonic across 1000 samples, slower FINALE_1V1', () => {
    const realDur = 10_000;
    const tl = buildReplayTimeline({
      realDurationSec: realDur,
      phaseMarks: [
        { phase: 'HEAD_START', offsetSec: 0 },
        { phase: 'OPEN_HUNT', offsetSec: 800 },
        { phase: 'FINALE_1V1', offsetSec: 8800 },
      ],
      events: [{ offsetSec: 3000, type: 'TAG' }],
      mode: 'CINEMATIC_60S',
      targetPlaybackSec: 60,
    });
    expect(playbackToRealSec(tl, 0)).toBe(0);
    expect(playbackToRealSec(tl, 60)).toBe(realDur);

    let prev = -1;
    for (let i = 0; i <= 1000; i++) {
      const p = (i / 1000) * 60;
      const r = playbackToRealSec(tl, p);
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }

    // Compare play sec per real sec during HEAD_START vs FINALE_1V1
    const headSeg = tl.segments[0];
    const finaleSeg = tl.segments[tl.segments.length - 2]; // right before freeze hold
    const headDensity = (headSeg.playEnd - headSeg.playStart) / Math.max(1, headSeg.realEnd - headSeg.realStart);
    const finaleDensity = (finaleSeg.playEnd - finaleSeg.playStart) / Math.max(1, finaleSeg.realEnd - finaleSeg.realStart);
    expect(finaleDensity).toBeGreaterThan(headDensity);
  });

  it('5. gap interpolation parks dot at last-known fix when dt > 180s (no teleport slide)', () => {
    const pts: EncodedTrailPoint[] = [
      encodePoint(0, 26.8200, 75.8600),
      encodePoint(60, 26.8210, 75.8600),
      encodePoint(460, 26.8250, 75.8650), // 400s gap > 180s
    ];
    const mid = interpolateTrackAt(pts, 30, undefined, 180);
    expect(mid?.isGap).toBe(false);
    expect(mid?.lat).toBeCloseTo(26.8205, 4);

    const gap = interpolateTrackAt(pts, 250, undefined, 180);
    expect(gap?.isGap).toBe(true);
    expect(gap?.lat).toBeCloseTo(26.8210, 4);
    expect(gap?.lng).toBeCloseTo(75.8600, 4);
  });

  it('6. eliminated player stops moving after eliminatedAtSec', () => {
    const pts: EncodedTrailPoint[] = [
      encodePoint(0, 26.8200, 75.8600),
      encodePoint(100, 26.8210, 75.8600),
      encodePoint(200, 26.8220, 75.8600),
    ];
    const after = interpolateTrackAt(pts, 180, 100);
    expect(after?.eliminated).toBe(true);
    expect(after?.lat).toBeCloseTo(26.8210, 4);
  });

  it('7. privacy sanitization strips names/codes cleanly and never leaks secrets', () => {
    const raw: ReplayFullPayload = {
      meta: {
        compiledAtMs: 1,
        gameTitle: 'BLACKOUT',
        eventLabel: 'PRAVAH 2027',
        gameStartMs: 0,
        gameEndMs: 1000,
        realDurationSec: 1000,
        targetPlaybackSec: 60,
        campusCenter: { lat: 26.82, lng: 75.86 },
        bounds: { minLat: 26.81, maxLat: 26.83, minLng: 75.85, maxLng: 75.87 },
        chunkCount: 1,
        zones: [],
        waves: [],
        phaseMarks: [],
        events: [
          {
            offsetSec: 100,
            type: 'TAG',
            primaryCode: 'BLK-001',
            secondaryCode: 'BLK-002',
            primaryName: 'Aarav',
            secondaryName: 'Priya',
          },
        ],
        playersSummary: [
          {
            ephemId: 'P01',
            publicCode: 'BLK-001',
            displayName: 'Aarav',
            finalStatus: 'ALIVE',
            tagsCount: 1,
            distanceKm: 2,
          },
        ],
        winners: {
          champion: { ephemId: 'P01', publicCode: 'BLK-001', displayName: 'Aarav', tagsCount: 1 },
        },
        totalPlayers: 1,
        totalValidPoints: 1,
        totalEliminations: 1,
        totalWaves: 0,
        replayPrivacyMode: 'FULL_NAMES',
        replayPublished: true,
      },
      tracks: [{ ephemId: 'P01', points: [] }],
    };

    const callsign = sanitizeReplayForPrivacy(raw, 'CALLSIGN_ONLY');
    expect(JSON.stringify(callsign)).not.toContain('Aarav');
    expect(JSON.stringify(callsign)).toContain('BLK-001');

    const anon = sanitizeReplayForPrivacy(raw, 'ANONYMOUS');
    expect(JSON.stringify(anon)).not.toContain('Aarav');
    expect(JSON.stringify(anon)).not.toContain('BLK-001');
  });

  it('8. purge schema separates purgeLiveLocations and purgeCompiledReplay cleanly', () => {
    expect(
      adminGpsPurgeSchema.safeParse({ purgeLiveLocations: true, purgeCompiledReplay: false }).success
    ).toBe(true);
    expect(
      adminGpsPurgeSchema.safeParse({ purgeLiveLocations: false, purgeCompiledReplay: true }).success
    ).toBe(true);
  });

  it('9. firestore.rules denies replay_compiled & replay_chunks; renderer avoids ctx.filter', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toMatch(/match \/replay_compiled\/\{docId\}\s*\{\s*allow read, write: if false;/);
    expect(rules).toMatch(/match \/replay_chunks\/\{chunkId\}\s*\{\s*allow read, write: if false;/);

    const renderer = fs.readFileSync(path.join(process.cwd(), 'src/lib/replay-renderer.ts'), 'utf8');
    expect(renderer).not.toMatch(/ctx\.filter\s*=/);
  });
});
