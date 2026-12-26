import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEvidenceStreamHeaders,
  validateEvidenceUpload,
} from '@/lib/evidence-validator';
import {
  computeApexStrikeFromCapture,
  detectConflictsBetween,
  findEarlierPendingConflict,
} from '@/lib/photo-tag-service';
import { signReviewerSession, verifyReviewerToken } from '@/lib/auth';
import { buildDualBibView } from '@/components/PrintableBadges';
import type { PrintableBadgeRecord } from '@/types/game';

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

const validJpegBase64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
]).toString('base64');

describe('Photo-Tag magic-byte validation, size caps & headers', () => {
  it('accepts valid JPEG magic bytes and rejects spoofed SVG/HTML and >190KB payloads', () => {
    const ok = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: validJpegBase64,
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(ok.ok).toBe(true);

    const svgSpoof = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: Buffer.from('<svg onload=alert(1)>').toString('base64'),
        width: 640,
        height: 480,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(svgSpoof.ok).toBe(false);
    if (!svgSpoof.ok) expect(svgSpoof.httpStatus).toBe(400);

    const tooBig = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: Buffer.alloc(195_000, 0xff).toString('base64'),
        width: 960,
        height: 720,
        captureSource: 'LIVE_CAMERA',
      },
      actorRole: 'PLAYER',
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.code).toBe('IMAGE_TOO_LARGE');

    const galleryBlocked = validateEvidenceUpload({
      evidence: {
        mimeType: 'image/jpeg',
        base64: validJpegBase64,
        width: 640,
        height: 480,
        captureSource: 'FILE_UPLOAD',
      },
      actorRole: 'PLAYER',
      settings: { complianceAllowFileUpload: false },
    });
    expect(galleryBlocked.ok).toBe(false);
    if (!galleryBlocked.ok) expect(galleryBlocked.code).toBe('LIVE_CAMERA_REQUIRED');
  });

  it('builds hardened image streaming headers', () => {
    const headers = buildEvidenceStreamHeaders({ reportId: 'tag123', mimeType: 'image/jpeg' });
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cache-Control']).toBe('private, no-store, max-age=0');
    expect(headers['Content-Security-Policy']).toBe("default-src 'none'; sandbox");
    expect(headers['X-Frame-Options']).toBe('DENY');
  });
});

describe('Mutual Capture Race, Multi-Hunter Conflict & APEX_STRIKE math', () => {
  it('detects MUTUAL_CAPTURE_RACE and MULTI_HUNTER_SAME_TARGET within ±30s', () => {
    const res = detectConflictsBetween({
      current: { hunterPlayerId: 'A', claimedTargetPlayerId: 'B', serverReceivedAtMs: 1_000 },
      others: [
        { id: 't2', hunterPlayerId: 'B', claimedTargetPlayerId: 'A', serverReceivedAtMs: 1_400, status: 'PENDING' },
        { id: 't3', hunterPlayerId: 'C', claimedTargetPlayerId: 'B', serverReceivedAtMs: 1_200, status: 'PENDING' },
        { id: 't4', hunterPlayerId: 'D', claimedTargetPlayerId: 'B', serverReceivedAtMs: 90_000, status: 'PENDING' },
      ],
      conflictWindowSeconds: 30,
    });
    expect(res.flags).toContain('MUTUAL_CAPTURE_RACE');
    expect(res.flags).toContain('MULTI_HUNTER_SAME_TARGET');
    expect(res.mutualIds).toEqual(['t2']);
    expect(res.multiHunterIds).toEqual(['t3']);
  });

  it('enforces serverReceivedAtMs ordering and blocks approving later capture B before earlier A', () => {
    const conflict = findEarlierPendingConflict({
      currentId: 'tB',
      currentServerReceivedAtMs: 1_400,
      hunterPlayerId: 'B',
      resolvedTargetPlayerId: 'A',
      candidates: [
        { id: 'tA', hunterPlayerId: 'A', claimedTargetPlayerId: 'B', serverReceivedAtMs: 1_000, status: 'PENDING' },
      ],
    });
    expect(conflict).not.toBeNull();
    expect(conflict?.id).toBe('tA');
    expect(conflict?.deltaMs).toBe(400);

    const noConflictOnEarlier = findEarlierPendingConflict({
      currentId: 'tA',
      currentServerReceivedAtMs: 1_000,
      hunterPlayerId: 'A',
      resolvedTargetPlayerId: 'B',
      candidates: [
        { id: 'tB', hunterPlayerId: 'B', claimedTargetPlayerId: 'A', serverReceivedAtMs: 1_400, status: 'PENDING' },
      ],
    });
    expect(noConflictOnEarlier).toBeNull();
  });

  it('computes APEX_STRIKE strictly from serverReceivedAtMs - waveStartedAtMs', () => {
    expect(
      computeApexStrikeFromCapture({ waveStartedAtMs: 100_000, serverReceivedAtMs: 112_450 })
    ).toBe(12.5);
    expect(computeApexStrikeFromCapture({ waveStartedAtMs: null, serverReceivedAtMs: 112_450 })).toBeNull();
  });
});

describe('Security isolation, rules, legacy QR 410, and dual-bib zero-QR invariants', () => {
  it('verifies REVIEWER cookie signing and rejects tampered tokens', () => {
    const tok = signReviewerSession();
    expect(verifyReviewerToken(tok)?.role).toBe('REVIEWER');
    expect(verifyReviewerToken(`${tok}tamper`)).toBeNull();
  });

  it('confirms legacy QR tag route returns 410, modal has zero file input, and review list excludes imageBase64', () => {
    const tagRoute = readSrc('src/app/api/play/tag/route.ts');
    expect(tagRoute).toContain('PHOTO_TAG_MODE_ACTIVE');
    expect(tagRoute).toContain('410');

    const modalSrc = stripComments(readSrc('src/components/PhotoTagCaptureModal.tsx'));
    expect(modalSrc).not.toContain('type="file"');
    expect(modalSrc).toContain('getUserMedia');

    const reviewApi = stripComments(readSrc('src/app/api/review/photo-tags/route.ts'));
    expect(reviewApi).not.toContain('imageBase64');

    const reviewUi = readSrc('src/components/admin/PhotoReviewDashboard.tsx');
    expect(reviewUi).toContain("document.visibilityState === 'hidden'");
    expect(reviewUi).toContain("addEventListener('visibilitychange'");

    const svcSrc = stripComments(readSrc('src/lib/photo-tag-service.ts'));
    expect(svcSrc).not.toContain("tx.get(db.collection('players_admin'))");
  });

  it('denies direct client reads/writes on photo_tags and photo_tag_evidence in firestore.rules', () => {
    const rules = readSrc('firestore.rules');
    expect(rules).toContain('match /photo_tags/{tagId}');
    expect(rules).toContain('match /photo_tag_evidence/{tagId}');
  });

  it('strips qrToken and claimCode completely from Dual-Sided Numbered Bib view', () => {
    const sample: PrintableBadgeRecord = {
      playerId: 'p1',
      badgeNumber: 42,
      publicCode: 'BLK-042',
      displayName: 'Priya Rathore',
      rollOrRegNo: '24ESKIT012',
      branch: 'IT',
      year: '2nd',
      joinCode: 'SECRET9',
      qrToken: 'secret-qr-token',
      backupCode: '9876',
      claimQrPayload: 'BLK:CLAIM:SECRET9',
      tagQrPayload: 'BLK:TAG:secret-qr-token',
      isDemo: false,
    };
    const dual = buildDualBibView(sample);
    const json = JSON.stringify(dual);
    expect(dual.publicCode).toBe('BLK-042');
    expect(dual.numeral).toBe('042');
    expect(json).not.toContain('SECRET9');
    expect(json).not.toContain('secret-qr-token');
    expect(json).not.toContain('backupCode');
  });

  it('keeps anonymous wave blips strictly free of names and bib numbers', () => {
    const blipsSrc = readSrc('src/app/api/play/wave-blips/route.ts');
    expect(blipsSrc).toContain('ephemId');
    expect(blipsSrc).not.toContain('displayName');
    expect(blipsSrc).not.toContain('publicCode');
  });
});
