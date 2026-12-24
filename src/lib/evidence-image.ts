'use client';

import type {
  ComplianceEvidenceCaptureSource,
  ComplianceEvidenceMime,
  ComplianceEvidencePayload,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // CLIENT-SIDE EXIF/GPS-STRIPPING EVIDENCE COMPRESSION
// Zero external dependencies, zero Firebase Storage, works on Android & iOS.
// Re-encoding through <canvas> naturally strips EXIF/GPS/camera metadata!
// ==============================================================================

export const MAX_EVIDENCE_BINARY_BYTES = 184_320; // 180 KB binary target
export const MAX_RAW_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB input guard
export const ALLOWED_INPUT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface CompressedEvidenceResult extends ComplianceEvidencePayload {
  byteSize: number;
  previewDataUrl: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Failed to encode compressed image.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read compressed image.'));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: ComplianceEvidenceMime,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function scaleDimensions(
  srcW: number,
  srcH: number,
  maxLongSide: number
): { width: number; height: number } {
  if (srcW <= 0 || srcH <= 0) return { width: 640, height: 480 };
  const longSide = Math.max(srcW, srcH);
  if (longSide <= maxLongSide) return { width: srcW, height: srcH };
  const scale = maxLongSide / longSide;
  return {
    width: Math.max(64, Math.round(srcW * scale)),
    height: Math.max(64, Math.round(srcH * scale)),
  };
}

/**
 * Compresses a drawn image/video source through an offscreen canvas (stripping
 * all original EXIF/GPS metadata) down to <= 180 KB JPEG (or WebP if smaller).
 */
export async function compressSourceToEvidence(input: {
  source: CanvasImageSource;
  sourceWidth: number;
  sourceHeight: number;
  captureSource: ComplianceEvidenceCaptureSource;
}): Promise<CompressedEvidenceResult> {
  const attempts: Array<{ maxSide: number; quality: number }> = [
    { maxSide: 960, quality: 0.78 },
    { maxSide: 960, quality: 0.66 },
    { maxSide: 960, quality: 0.54 },
    { maxSide: 960, quality: 0.42 },
    { maxSide: 720, quality: 0.50 },
  ];

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas compression unavailable on this device.');

  let bestBlob: Blob | null = null;
  let bestMime: ComplianceEvidenceMime = 'image/jpeg';
  let bestW = 0;
  let bestH = 0;

  for (const step of attempts) {
    const { width, height } = scaleDimensions(
      input.sourceWidth,
      input.sourceHeight,
      step.maxSide
    );
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(input.source, 0, 0, width, height);

    const jpegBlob = await canvasToBlobAsync(canvas, 'image/jpeg', step.quality);
    const webpBlob = await canvasToBlobAsync(canvas, 'image/webp', step.quality);

    // Pick whichever supported output is smallest
    let candidate = jpegBlob;
    let candidateMime: ComplianceEvidenceMime = 'image/jpeg';
    if (
      webpBlob &&
      webpBlob.type === 'image/webp' &&
      (!candidate || webpBlob.size < candidate.size)
    ) {
      candidate = webpBlob;
      candidateMime = 'image/webp';
    }

    if (candidate) {
      bestBlob = candidate;
      bestMime = candidateMime;
      bestW = width;
      bestH = height;
      if (candidate.size <= MAX_EVIDENCE_BINARY_BYTES) break;
    }
  }

  if (!bestBlob || bestBlob.size > MAX_EVIDENCE_BINARY_BYTES) {
    throw new Error('Could not compress photo under 180 KB. Move closer and retake.');
  }

  const base64 = await blobToBase64(bestBlob);
  return {
    mimeType: bestMime,
    base64,
    width: bestW,
    height: bestH,
    byteSize: bestBlob.size,
    captureSource: input.captureSource,
    previewDataUrl: `data:${bestMime};base64,${base64}`,
  };
}

export async function compressVideoFrameToEvidence(
  video: HTMLVideoElement
): Promise<CompressedEvidenceResult> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) {
    throw new Error('Camera frame not ready yet. Please try again.');
  }
  return compressSourceToEvidence({
    source: video,
    sourceWidth: w,
    sourceHeight: h,
    captureSource: 'LIVE_CAMERA',
  });
}

export async function compressFileToEvidence(
  file: File
): Promise<CompressedEvidenceResult> {
  if (!ALLOWED_INPUT_TYPES.has(file.type)) {
    throw new Error('Unsupported format. Use JPEG, PNG, or WebP (no SVG/HEIC).');
  }
  if (file.size > MAX_RAW_UPLOAD_BYTES) {
    throw new Error('Photo exceeds 8 MB raw limit.');
  }

  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = objUrl;
    });
    return await compressSourceToEvidence({
      source: img,
      sourceWidth: img.naturalWidth,
      sourceHeight: img.naturalHeight,
      captureSource: 'FILE_UPLOAD',
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Generates a pure procedural synthetic back-QR violation demo card in browser.
 * Contains ZERO real people — used strictly for faculty/committee Demo Mode.
 */
export async function generateSyntheticDemoEvidence(): Promise<CompressedEvidenceResult> {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  ctx.fillStyle = '#09090B';
  ctx.fillRect(0, 0, 640, 480);

  // Grid
  ctx.strokeStyle = 'rgba(244,244,245,0.06)';
  for (let x = 0; x < 640; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 480);
    ctx.stroke();
  }
  for (let y = 0; y < 480; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(640, y);
    ctx.stroke();
  }

  // Stylized upper-back silhouette + obscured placard
  ctx.fillStyle = '#18181B';
  ctx.strokeStyle = '#3F3F46';
  ctx.lineWidth = 2;
  ctx.fillRect(210, 120, 220, 250);
  ctx.strokeRect(210, 120, 220, 250);

  // Covered placard box
  ctx.fillStyle = '#27272A';
  ctx.fillRect(255, 165, 130, 110);
  ctx.strokeStyle = '#DC2626';
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(255, 165, 130, 110);
  ctx.setLineDash([]);

  ctx.fillStyle = '#EF4444';
  ctx.font = 'bold 14px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('QR OBSCURED', 320, 224);

  ctx.fillStyle = '#D97706';
  ctx.font = 'bold 18px monospace';
  ctx.fillText('DEMO EVIDENCE', 320, 68);
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '12px monospace';
  ctx.fillText('SAMPLE BACK-QR VIOLATION SILHOUETTE • NO REAL PERSON', 320, 422);

  return compressSourceToEvidence({
    source: canvas,
    sourceWidth: 640,
    sourceHeight: 480,
    captureSource: 'DEMO_SYNTHETIC',
  });
}
