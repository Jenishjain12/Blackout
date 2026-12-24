import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEvidenceStreamHeaders,
  checkEvidenceMagicBytes,
  MAX_EVIDENCE_DECODED_BYTES,
  validateEvidenceUpload,
} from '@/lib/evidence-validator';
import {
  MAX_BODY_BYTES_DEFAULT,
  MAX_BODY_BYTES_EVIDENCE,
  readBoundedJson,
} from '@/lib/http-security';
import { complianceEvidenceSchema } from '@/lib/validation';

function makeValidJpegB64(extraBytes = 128): string {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const body = Buffer.alloc(extraBytes, 0x42);
  return Buffer.concat([header, body]).toString('base64');
}

function makeValidWebpB64(extraBytes = 128): string {
  const header = Buffer.from([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, // WEBP
  ]);
  const body = Buffer.alloc(extraBytes, 0x33);
  return Buffer.concat([header, body]).toString('base64');
}

describe('Confidential Compliance Evidence Photo Attachments', () => {
  it('1. validates exact JPEG & WebP magic bytes and rejects spoofed SVG/PNG/oversized payloads', () => {
    const jpgBuf = Buffer.from(makeValidJpegB64(), 'base64');
    const webpBuf = Buffer.from(makeValidWebpB64(), 'base64');
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    expect(checkEvidenceMagicBytes(jpgBuf, 'image/jpeg')).toBe(true);
    expect(checkEvidenceMagicBytes(webpBuf, 'image/webp')).toBe(true);
    expect(checkEvidenceMagicBytes(svgBuf, 'image/jpeg')).toBe(false);
    expect(checkEvidenceMagicBytes(pngBuf, 'image/jpeg')).toBe(false);
    expect(checkEvidenceMagicBytes(jpgBuf, 'image/webp')).toBe(false);

    const ok = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: makeValidJpegB64(256),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.sha256Hash).toHaveLength(64);
      expect(ok.sha256Short).toHaveLength(12);
    }

    const badSvg = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: svgBuf.toString('base64'),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(badSvg.ok).toBe(false);
    if (!badSvg.ok) expect(badSvg.httpStatus).toBe(400);

    const huge = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: makeValidJpegB64(MAX_EVIDENCE_DECODED_BYTES + 100),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.code).toBe('IMAGE_TOO_LARGE');
  });

  it('2. enforces complianceEvidenceEnabled, LIVE_CAMERA policy, and DEMO_SYNTHETIC gating', () => {
    const baseEv = {
      mimeType: 'image/jpeg' as const,
      base64: makeValidJpegB64(100),
      width: 640,
      height: 480,
      captureSource: 'FILE_UPLOAD' as const,
    };

    const disabled = validateEvidenceUpload({
      evidence: baseEv,
      settings: { complianceEvidenceEnabled: false },
      actorRole: 'PLAYER',
    });
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) expect(disabled.httpStatus).toBe(403);

    const blockedUpload = validateEvidenceUpload({
      evidence: baseEv,
      settings: { complianceAllowFileUpload: false },
      actorRole: 'PLAYER',
    });
    expect(blockedUpload.ok).toBe(false);
    if (!blockedUpload.ok) expect(blockedUpload.code).toBe('LIVE_CAMERA_REQUIRED');

    const allowedUpload = validateEvidenceUpload({
      evidence: baseEv,
      settings: { complianceAllowFileUpload: true },
      actorRole: 'PLAYER',
    });
    expect(allowedUpload.ok).toBe(true);

    const blockedSynth = validateEvidenceUpload({
      evidence: { ...baseEv, captureSource: 'DEMO_SYNTHETIC' },
      actorRole: 'PLAYER',
    });
    expect(blockedSynth.ok).toBe(false);

    const allowedSynth = validateEvidenceUpload({
      evidence: { ...baseEv, captureSource: 'DEMO_SYNTHETIC' },
      actorRole: 'ADMIN',
      allowDemoSynthetic: true,
    });
    expect(allowedSynth.ok).toBe(true);
  });

  it('3. produces identical sha256Hash for duplicate photo bytes (feeds anomaly detector)', () => {
    const b64 = makeValidJpegB64(180);
    const a = validateEvidenceUpload({
      evidence: { mimeType: 'image/jpeg', base64: b64, width: 640, height: 480, captureSource: 'LIVE_CAMERA' },
      actorRole: 'PLAYER',
    });
    const b = validateEvidenceUpload({
      evidence: { mimeType: 'image/jpeg', base64: b64, width: 640, height: 480, captureSource: 'LIVE_CAMERA' },
      actorRole: 'PLAYER',
    });
    expect(a.ok && b.ok && a.sha256Hash === b.sha256Hash).toBe(true);
  });

  it('4. strict Zod schema rejects unknown fields and invalid MIME types', () => {
    expect(
      complianceEvidenceSchema.safeParse({
        mimeType: 'image/svg+xml',
        base64: makeValidJpegB64(100),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      }).success
    ).toBe(false);

    expect(
      complianceEvidenceSchema.safeParse({
        mimeType: 'image/jpeg',
        base64: makeValidJpegB64(100),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
        spoofedAdmin: true,
      }).success
    ).toBe(false);
  });

  it('5. builds hardened binary stream headers (nosniff, private no-store, sandbox CSP)', () => {
    const headers = buildEvidenceStreamHeaders({
      reportId: 'abc123def456',
      mimeType: 'image/jpeg',
    });
    expect(headers['Content-Type']).toBe('image/jpeg');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cache-Control']).toBe('private, no-store, max-age=0');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
  });

  it('6. enforces strict body-size separation (384 KB evidence route vs 16 KB default)', async () => {
    const largePayload = JSON.stringify({ note: 'x'.repeat(240_000) });
    const reqDefault = new Request('http://localhost/api/play/tag', {
      method: 'POST',
      body: largePayload,
      headers: { 'Content-Type': 'application/json' },
    });
    const r1 = await readBoundedJson(reqDefault, MAX_BODY_BYTES_DEFAULT);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.response.status).toBe(413);

    const reqEv = new Request('http://localhost/api/play/report-badge', {
      method: 'POST',
      body: largePayload,
      headers: { 'Content-Type': 'application/json' },
    });
    const r2 = await readBoundedJson(reqEv, MAX_BODY_BYTES_EVIDENCE);
    expect(r2.ok).toBe(true);
  });

  it('7. static audit: firestore.rules denies direct client access to compliance_evidence', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toMatch(
      /match\s+\/compliance_evidence\/\{reportId\}\s*\{[\s\S]*allow read, write: if false;/
    );
  });

  it('8. static audit: zero imageBase64 leaks in list views, caster, display, dossier, or players_private', () => {
    for (const file of [
      'src/lib/caster-engine.ts',
      'src/app/api/admin/compliance/route.ts',
      'src/app/api/marshal/compliance/route.ts',
      'src/app/api/play/dossier/route.ts',
      'src/app/api/display/reveal/route.ts',
      'src/app/api/display/awards/route.ts',
    ]) {
      const content = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(content).not.toContain('imageBase64');
      expect(content).not.toContain('evidenceSha256Short');
    }
  });

  it('9. static audit: zero Firebase Storage / Sharp / Cloudinary dependencies introduced', () => {
    const pkg = fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8');
    expect(pkg).not.toContain('cloudinary');
    expect(pkg).not.toContain('"sharp"');
    const evImg = fs.readFileSync(path.join(process.cwd(), 'src/lib/evidence-image.ts'), 'utf8');
    expect(evImg).not.toContain('firebase/storage');
  });

  it('10. static audit: camera tracks stop cleanly and marshal route enforces OPEN/WARNED + flag', () => {
    const box = fs.readFileSync(path.join(process.cwd(), 'src/components/EvidenceCaptureBox.tsx'), 'utf8');
    expect(box).toContain('track.stop()');
    expect(box).toContain('visibilitychange');

    const marshalEv = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/marshal/compliance/[id]/evidence/route.ts'),
      'utf8'
    );
    expect(marshalEv).toContain('marshalCanViewEvidencePhotos');
    expect(marshalEv).toContain("'OPEN'");
    expect(marshalEv).toContain("'WARNED'");
    expect(marshalEv).toContain('buildEvidenceStreamHeaders');

    const adminEv = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/admin/compliance/[id]/evidence/route.ts'),
      'utf8'
    );
    expect(adminEv).toContain('verifyAdminAuth');
    expect(adminEv).toContain('COMPLIANCE_EVIDENCE_DELETED');
  });
});
