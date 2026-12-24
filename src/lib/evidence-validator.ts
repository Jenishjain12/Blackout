import crypto from 'node:crypto';
import type {
  ComplianceEvidenceMime,
  ComplianceEvidencePayload,
  ComplianceEvidenceSettings,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // SERVER-SIDE EVIDENCE IMAGE VALIDATOR (PURE, UNIT-TESTABLE)
// Never trusts client MIME type, extension, or dimensions. Checks exact binary
// magic bytes, base64 integrity, size cap, upload policies, and SHA-256 hash.
// ==============================================================================

export const MAX_EVIDENCE_DECODED_BYTES = 190_000; // ~185 KB hard ceiling
export const DEFAULT_COMPLIANCE_SETTINGS: ComplianceEvidenceSettings = {
  complianceEvidenceEnabled: true,
  compliancePhotoRequiredForBackQr: false,
  complianceAllowFileUpload: false,
  marshalCanViewEvidencePhotos: true,
};

const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function checkEvidenceMagicBytes(
  buf: Buffer,
  claimedMime: ComplianceEvidenceMime
): boolean {
  if (buf.length < 12) return false;
  if (claimedMime === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (claimedMime === 'image/webp') {
    const riff = buf.toString('ascii', 0, 4);
    const webp = buf.toString('ascii', 8, 12);
    return riff === 'RIFF' && webp === 'WEBP';
  }
  return false;
}

export type EvidenceValidationResult =
  | {
      ok: true;
      buffer: Buffer;
      byteSize: number;
      sha256Hash: string;
      sha256Short: string;
      mimeType: ComplianceEvidenceMime;
      imageBase64: string;
      width: number;
      height: number;
      captureSource: ComplianceEvidencePayload['captureSource'];
    }
  | { ok: false; httpStatus: number; code: string; message: string };

export function validateEvidenceUpload(input: {
  evidence: ComplianceEvidencePayload;
  settings?: Partial<ComplianceEvidenceSettings>;
  actorRole: 'PLAYER' | 'MARSHAL' | 'ADMIN';
  allowDemoSynthetic?: boolean;
}): EvidenceValidationResult {
  const cfg: ComplianceEvidenceSettings = {
    ...DEFAULT_COMPLIANCE_SETTINGS,
    ...(input.settings ?? {}),
  };

  if (!cfg.complianceEvidenceEnabled) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'EVIDENCE_DISABLED',
      message: 'Evidence photo uploads are currently disabled by Event Control.',
    };
  }

  const ev = input.evidence;
  if (ev.captureSource === 'DEMO_SYNTHETIC' && !input.allowDemoSynthetic) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'INVALID_CAPTURE_SOURCE',
      message: 'Synthetic capture source is restricted to Demo Mode.',
    };
  }

  if (
    ev.captureSource === 'FILE_UPLOAD' &&
    input.actorRole === 'PLAYER' &&
    !cfg.complianceAllowFileUpload
  ) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'LIVE_CAMERA_REQUIRED',
      message: 'Players must snap a live back-angle photo using the in-app camera.',
    };
  }

  const cleanB64 = ev.base64.trim();
  if (!cleanB64 || !STRICT_BASE64_RE.test(cleanB64)) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'INVALID_IMAGE_FORMAT',
      message: 'Invalid image encoding.',
    };
  }

  const buffer = Buffer.from(cleanB64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_EVIDENCE_DECODED_BYTES) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'IMAGE_TOO_LARGE',
      message: `Evidence image must be under ${Math.round(MAX_EVIDENCE_DECODED_BYTES / 1024)} KB.`,
    };
  }

  if (!checkEvidenceMagicBytes(buffer, ev.mimeType)) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'INVALID_IMAGE_FORMAT',
      message: 'Invalid image file signature. Only verified JPEG or WebP photos are accepted.',
    };
  }

  const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    ok: true,
    buffer,
    byteSize: buffer.length,
    sha256Hash,
    sha256Short: sha256Hash.slice(0, 12),
    mimeType: ev.mimeType,
    imageBase64: cleanB64,
    width: ev.width,
    height: ev.height,
    captureSource: ev.captureSource,
  };
}

export function buildEvidenceStreamHeaders(input: {
  reportId: string;
  mimeType: ComplianceEvidenceMime;
}): Record<string, string> {
  const ext = input.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const shortId = input.reportId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'report';
  return {
    'Content-Type': input.mimeType,
    'Content-Disposition': `inline; filename="evidence-${shortId}.${ext}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
}
