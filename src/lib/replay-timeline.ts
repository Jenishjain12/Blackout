import type {
  EncodedTrailPoint,
  ReplayEvent,
  ReplayPhaseMark,
  ReplaySpeedMode,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // NON-LINEAR 60-SECOND CINEMATIC TIME-WARP & INTERPOLATOR
// Pure, strictly monotonic mapping: playbackSec (0..60) <-> realOffsetSec.
// Zero fake straight-line teleports across >180s GPS gaps!
// ==============================================================================

export interface TimelineSegment {
  playStart: number;
  playEnd: number;
  realStart: number;
  realEnd: number;
}

export interface ReplayTimeline {
  mode: ReplaySpeedMode;
  totalPlaybackSec: number;
  realDurationSec: number;
  freezeStartPlaySec: number;
  segments: TimelineSegment[];
}

export function buildReplayTimeline(input: {
  realDurationSec: number;
  phaseMarks: ReplayPhaseMark[];
  events: ReplayEvent[];
  mode: ReplaySpeedMode;
  targetPlaybackSec?: number;
}): ReplayTimeline {
  const totalPlay = input.targetPlaybackSec ?? 60;
  const realDur = Math.max(60, input.realDurationSec);

  if (input.mode === 'LINEAR_60S') {
    return {
      mode: 'LINEAR_60S',
      totalPlaybackSec: totalPlay,
      realDurationSec: realDur,
      freezeStartPlaySec: totalPlay,
      segments: [{ playStart: 0, playEnd: totalPlay, realStart: 0, realEnd: realDur }],
    };
  }

  // Reserve final 4.0s for the dimmed Champion / Top Hunter freeze-frame
  const freezeHoldSec = 4.0;
  const activePlaySec = Math.max(10, totalPlay - freezeHoldSec);

  // Build weighted bins across the real duration (every ~2% slice)
  const binCount = 50;
  const binReal = realDur / binCount;
  const weights: number[] = [];

  const finaleMark = input.phaseMarks.find((m) => m.phase === 'FINALE_1V1');
  const headStartEnd = input.phaseMarks.find((m) => m.phase === 'OPEN_HUNT')?.offsetSec ?? realDur * 0.08;

  for (let i = 0; i < binCount; i++) {
    const t0 = i * binReal;
    const t1 = (i + 1) * binReal;
    let w = 1.0;

    if (t1 <= headStartEnd) {
      w = 0.55; // brisk opening scatter
    }
    if (finaleMark && t1 >= finaleMark.offsetSec) {
      w = 3.2; // dramatic FINALE_1V1 slow-mo
    } else if (t0 >= realDur * 0.72) {
      w = 1.5; // escalating shrinking zone pace
    }

    // Inject drama deceleration pockets around eliminations & wave starts
    for (const ev of input.events) {
      if (ev.offsetSec >= t0 && ev.offsetSec < t1) {
        if (ev.type === 'TAG' || ev.type === 'SAFE_ZONE_OUT' || ev.type === 'RED_ZONE_OUT') {
          w += 1.4;
        } else if (ev.type === 'WAVE_START') {
          w += 0.9;
        }
      }
    }
    weights.push(w);
  }

  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const segments: TimelineSegment[] = [];
  let playCursor = 0;

  for (let i = 0; i < binCount; i++) {
    const playSpan = (weights[i] / totalWeight) * activePlaySec;
    const playEnd = i === binCount - 1 ? activePlaySec : playCursor + playSpan;
    segments.push({
      playStart: playCursor,
      playEnd,
      realStart: i * binReal,
      realEnd: i === binCount - 1 ? realDur : (i + 1) * binReal,
    });
    playCursor = playEnd;
  }

  // Final freeze hold maps continuously to realDur
  segments.push({
    playStart: activePlaySec,
    playEnd: totalPlay,
    realStart: realDur,
    realEnd: realDur,
  });

  return {
    mode: 'CINEMATIC_60S',
    totalPlaybackSec: totalPlay,
    realDurationSec: realDur,
    freezeStartPlaySec: activePlaySec,
    segments,
  };
}

export function playbackToRealSec(timeline: ReplayTimeline, playSec: number): number {
  if (playSec <= 0) return 0;
  if (playSec >= timeline.totalPlaybackSec) return timeline.realDurationSec;

  for (const seg of timeline.segments) {
    if (playSec >= seg.playStart && playSec <= seg.playEnd) {
      const span = seg.playEnd - seg.playStart;
      if (span <= 0) return seg.realEnd;
      const frac = (playSec - seg.playStart) / span;
      return seg.realStart + frac * (seg.realEnd - seg.realStart);
    }
  }
  return timeline.realDurationSec;
}

export function realToPlaybackSec(timeline: ReplayTimeline, realSec: number): number {
  if (realSec <= 0) return 0;
  if (realSec >= timeline.realDurationSec) return timeline.freezeStartPlaySec;

  for (const seg of timeline.segments) {
    if (seg.realEnd <= seg.realStart) continue;
    if (realSec >= seg.realStart && realSec <= seg.realEnd) {
      const frac = (realSec - seg.realStart) / (seg.realEnd - seg.realStart);
      return seg.playStart + frac * (seg.playEnd - seg.playStart);
    }
  }
  return timeline.freezeStartPlaySec;
}

export interface InterpolatedPosition {
  lat: number;
  lng: number;
  flags: number;
  isGap: boolean;
  eliminated: boolean;
}

/**
 * Smoothly interpolates a player's track at `realOffsetSec`.
 * - Stops moving & reports `eliminated: true` after `eliminatedAtSec`.
 * - When gap between adjacent real samples exceeds `maxGapSec` (default 180s),
 *   parks the dot at the previous known fix with `isGap: true` (no fake teleport slide!).
 */
export function interpolateTrackAt(
  points: EncodedTrailPoint[],
  realOffsetSec: number,
  eliminatedAtSec?: number,
  maxGapSec = 180
): InterpolatedPosition | null {
  if (points.length === 0) return null;

  const isEliminated =
    eliminatedAtSec !== undefined && realOffsetSec >= eliminatedAtSec;
  const querySec = isEliminated ? eliminatedAtSec! : realOffsetSec;

  const first = points[0];
  if (querySec <= first[0]) {
    return {
      lat: first[1] / 1e5,
      lng: first[2] / 1e5,
      flags: first[3],
      isGap: false,
      eliminated: isEliminated,
    };
  }

  const last = points[points.length - 1];
  if (querySec >= last[0]) {
    return {
      lat: last[1] / 1e5,
      lng: last[2] / 1e5,
      flags: last[3],
      isGap: false,
      eliminated: isEliminated,
    };
  }

  // Binary search for bounding pair [lo, lo + 1]
  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= querySec) lo = mid;
    else hi = mid;
  }

  const a = points[lo];
  const b = points[lo + 1];
  const dt = b[0] - a[0];

  if (dt > maxGapSec) {
    return {
      lat: a[1] / 1e5,
      lng: a[2] / 1e5,
      flags: a[3],
      isGap: true,
      eliminated: isEliminated,
    };
  }

  const frac = dt > 0 ? (querySec - a[0]) / dt : 0;
  return {
    lat: (a[1] + (b[1] - a[1]) * frac) / 1e5,
    lng: (a[2] + (b[2] - a[2]) * frac) / 1e5,
    flags: a[3],
    isGap: false,
    eliminated: isEliminated,
  };
}
