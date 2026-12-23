import { ReplayRenderer } from '@/lib/replay-renderer';
import { buildReplayTimeline } from '@/lib/replay-timeline';
import type { ReplayCameraMode, ReplayFullPayload, ReplaySpeedMode } from '@/types/game';

// ==============================================================================
// BLACKOUT // ZERO-COST IN-BROWSER VIDEO EXPORTER (MediaRecorder @ 30fps)
// Exports true 1920×1080 (16:9) or 1080×1920 (9:16) .mp4 / .webm directly in
// the user's browser — ZERO FFmpeg server, ZERO paid video APIs!
// ==============================================================================

function pickSupportedMime(): { mimeType: string; ext: 'mp4' | 'webm' } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates: Array<{ mimeType: string; ext: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return null;
}

export async function exportReplayVideo(input: {
  payload: ReplayFullPayload;
  aspect: '16:9' | '9:16';
  cameraMode: ReplayCameraMode;
  speedMode: ReplaySpeedMode;
  useMapTiles: boolean;
  onProgress: (frame: number, totalFrames: number) => void;
}): Promise<{ ok: true; filename: string } | { ok: false; error: string }> {
  const format = pickSupportedMime();
  if (!format) {
    return {
      ok: false,
      error: 'MediaRecorder video export is not supported in this browser. Try Chrome or Edge.',
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = input.aspect === '9:16' ? 1080 : 1920;
  canvas.height = input.aspect === '9:16' ? 1920 : 1080;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false, error: 'Canvas 2D context unavailable.' };

  const fps = 30;
  const durationSec = 60;
  const totalFrames = fps * durationSec;
  const timeline = buildReplayTimeline({
    realDurationSec: input.payload.meta.realDurationSec,
    phaseMarks: input.payload.meta.phaseMarks,
    events: input.payload.meta.events,
    mode: input.speedMode,
    targetPlaybackSec: durationSec,
  });

  const renderer = new ReplayRenderer();
  let stream: MediaStream;
  try {
    stream = canvas.captureStream(fps);
  } catch {
    return { ok: false, error: 'Canvas captureStream unavailable in this browser.' };
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: format.mimeType,
    videoBitsPerSecond: input.aspect === '9:16' ? 5_000_000 : 6_500_000,
  });
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const donePromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: format.mimeType }));
  });

  recorder.start(250);

  // Render at brisk chunks using setTimeout(0) so progress UI stays responsive
  // Automatically disables tiles if cross-origin taint occurs
  let tilesEnabled = input.useMapTiles;
  for (let frame = 0; frame <= totalFrames; frame++) {
    const playSec = (frame / totalFrames) * durationSec;
    try {
      renderer.renderFrame(ctx, input.payload, timeline, playSec, {
        aspect: input.aspect,
        cameraMode: input.cameraMode,
        useMapTiles: tilesEnabled,
      });
    } catch {
      tilesEnabled = false;
      renderer.renderFrame(ctx, input.payload, timeline, playSec, {
        aspect: input.aspect,
        cameraMode: input.cameraMode,
        useMapTiles: false,
      });
    }
    if (frame % 15 === 0 || frame === totalFrames) {
      input.onProgress(frame, totalFrames);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  recorder.stop();
  const blob = await donePromise;
  const tag = input.aspect === '9:16' ? '9x16-reel' : '16x9-stage';
  const filename = `blackout-pravah-2027-replay-${tag}.${format.ext}`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);

  return { ok: true, filename };
}
