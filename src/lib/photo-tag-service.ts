// ==============================================================================
// BLACKOUT // FREE-FOR-ALL IN-APP PHOTO-TAG & 1-2s REVIEW ENGINE
// Reuses `validateEvidenceUpload`, `evaluateConcentricZones`, `haversineMeters`,
// `formatPublicEliminationMessage`, and `ttl-cache`.
// INVARIANTS:
//  - Zero 100-doc `players_admin` scans inside approval transactions.
//  - Canonical ordering strictly by `serverReceivedAtMs` (never client clock).
//  - Zero `imageBase64` inside `photo_tags`, `players_private`, or list responses.
// ==============================================================================

import { getAdminDb } from '@/lib/firebase-admin';
import { TAG_ALLOWED_PHASES } from '@/lib/constants';
import { formatPublicEliminationMessage, formatPublicCode } from '@/lib/game-engine';
import { evaluateConcentricZones, haversineMeters } from '@/lib/geofence';
import { validateEvidenceUpload } from '@/lib/evidence-validator';
import { getAllGeoZones, getOrInitGpsSettings } from '@/lib/gps-service';
import { getLocationStore } from '@/lib/location-store';
import { recordAnomalyAlert } from '@/lib/anomaly-detector';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import { CACHE_KEYS, invalidateCache } from '@/lib/ttl-cache';
import type {
  ComplianceEvidencePayload,
  GameStatePublic,
  PhotoTagConfig,
  PhotoTagConflictFlag,
  PhotoTagDoc,
  PhotoTagDqReason,
  PhotoTagEvidenceDoc,
  PhotoTagRejectReason,
  PhotoTagReviewerRole,
  PlayerAdminDoc,
  PlayerRecentPhotoTagView,
} from '@/types/game';

export const DEFAULT_PHOTO_TAG_CONFIG: PhotoTagConfig = {
  maxPendingPerHunter: 3,
  submitCooldownSeconds: 8,
  conflictWindowSeconds: 30,
  clientServerGpsMismatchMeters: 100,
  reviewLeaseSeconds: 20,
  autoSupersedeLaterPending: true,
  allowReviewerDirectDq: false,
  allowMarshalReview: true,
};

export const PHOTO_TAG_REJECT_LABELS: Record<PhotoTagRejectReason, string> = {
  BLURRY_OR_UNREADABLE: 'Blurry / Unreadable',
  NO_BIB_OR_FACE_PROOF: 'No Bib / Face Proof',
  OUT_OF_RANGE_OR_OBSTRUCTED: 'Out of Range / Obstructed',
  INVALID_ZONE: 'Invalid Zone (Safe/Red)',
  TARGET_EXEMPT: 'Target Exempt',
  CONTACT_VIOLATION: 'Contact Violation',
  STALE_OR_SCREEN_PHOTO: 'Stale / Screen Photo',
  SUPERSEDED_BY_EARLIER_CAPTURE: 'Target Already Eliminated',
  SUPERSEDED_HUNTER_ELIMINATED: 'Hunter Eliminated Earlier',
  DUPLICATE_SUBMISSION: 'Duplicate Submission',
  OTHER: 'Rejected by Reviewer',
};

/**
 * Pure APEX_STRIKE elapsed-seconds calculator using `capture.serverReceivedAtMs`
 * (NEVER reviewer approval timestamp!).
 */
export function computeApexStrikeFromCapture(input: {
  waveStartedAtMs: number | null | undefined;
  serverReceivedAtMs: number;
}): number | null {
  if (typeof input.waveStartedAtMs !== 'number' || input.waveStartedAtMs <= 0) {
    return null;
  }
  const diffSec = (input.serverReceivedAtMs - input.waveStartedAtMs) / 1000;
  if (!Number.isFinite(diffSec) || diffSec < 0) return null;
  return Math.round(diffSec * 10) / 10;
}

/**
 * Pure conflict classifier for pending/escalated captures within `±conflictWindowSeconds`.
 */
export function detectConflictsBetween(input: {
  current: { hunterPlayerId: string; claimedTargetPlayerId: string | null; serverReceivedAtMs: number };
  others: Array<{
    id: string;
    hunterPlayerId: string;
    claimedTargetPlayerId: string | null;
    serverReceivedAtMs: number;
    status: PhotoTagDoc['status'];
  }>;
  conflictWindowSeconds: number;
}): {
  flags: PhotoTagConflictFlag[];
  mutualIds: string[];
  multiHunterIds: string[];
} {
  const windowMs = Math.max(5, input.conflictWindowSeconds) * 1000;
  const flags = new Set<PhotoTagConflictFlag>();
  const mutualIds: string[] = [];
  const multiHunterIds: string[] = [];
  const tgt = input.current.claimedTargetPlayerId;
  if (!tgt) return { flags: [], mutualIds: [], multiHunterIds: [] };

  for (const o of input.others) {
    if (o.status !== 'PENDING' && o.status !== 'ESCALATED') continue;
    if (Math.abs(o.serverReceivedAtMs - input.current.serverReceivedAtMs) > windowMs) continue;

    if (o.hunterPlayerId === tgt && o.claimedTargetPlayerId === input.current.hunterPlayerId) {
      flags.add('MUTUAL_CAPTURE_RACE');
      mutualIds.push(o.id);
    } else if (o.claimedTargetPlayerId === tgt && o.hunterPlayerId !== input.current.hunterPlayerId) {
      flags.add('MULTI_HUNTER_SAME_TARGET');
      multiHunterIds.push(o.id);
    }
  }
  return { flags: Array.from(flags), mutualIds, multiHunterIds };
}

/**
 * Pure race-order guard: blocks approving a capture if an EARLIER unresolved
 * capture (`serverReceivedAtMs < current.serverReceivedAtMs`) involves either player.
 */
export function findEarlierPendingConflict(input: {
  currentId: string;
  currentServerReceivedAtMs: number;
  hunterPlayerId: string;
  resolvedTargetPlayerId: string;
  candidates: Array<{
    id: string;
    hunterPlayerId: string;
    claimedTargetPlayerId: string | null;
    serverReceivedAtMs: number;
    status: PhotoTagDoc['status'];
  }>;
}): { id: string; deltaMs: number } | null {
  let earliest: { id: string; serverReceivedAtMs: number } | null = null;
  for (const c of input.candidates) {
    if (c.id === input.currentId) continue;
    if (c.status !== 'PENDING' && c.status !== 'ESCALATED') continue;
    if (c.serverReceivedAtMs >= input.currentServerReceivedAtMs) continue;
    const touchesPlayers =
      c.hunterPlayerId === input.resolvedTargetPlayerId ||
      c.hunterPlayerId === input.hunterPlayerId ||
      c.claimedTargetPlayerId === input.resolvedTargetPlayerId ||
      c.claimedTargetPlayerId === input.hunterPlayerId;
    if (!touchesPlayers) continue;
    if (!earliest || c.serverReceivedAtMs < earliest.serverReceivedAtMs) {
      earliest = { id: c.id, serverReceivedAtMs: c.serverReceivedAtMs };
    }
  }
  if (!earliest) return null;
  return {
    id: earliest.id,
    deltaMs: input.currentServerReceivedAtMs - earliest.serverReceivedAtMs,
  };
}

async function appendHunterRecentTag(
  uid: string | null,
  item: PlayerRecentPhotoTagView
): Promise<void> {
  if (!uid) return;
  const ref = getAdminDb().collection('players_private').doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return;
  const existing = (snap.data()?.myRecentPhotoTags ?? []) as PlayerRecentPhotoTagView[];
  const filtered = existing.filter((x) => x.id !== item.id);
  await ref.set(
    { myRecentPhotoTags: [item, ...filtered].slice(0, 5), updatedAtMs: Date.now() },
    { merge: true }
  );
}

/**
 * Submits a live in-app photo-tag capture with server timestamp, GPS binding,
 * magic-byte check, SHA-256 duplicate detection, and mutual-race flagging.
 */
export async function submitPhotoTag(input: {
  hunter: PlayerAdminDoc;
  claimedTargetPublicCode?: string | null;
  note?: string;
  clientCapturedAtMs: number;
  clientGps?: { lat: number; lng: number; accuracyMeters: number } | null;
  evidence: ComplianceEvidencePayload;
  allowDemoSynthetic?: boolean;
}): Promise<
  | { ok: true; tag: PhotoTagDoc; cooldownSeconds: number }
  | { ok: false; httpStatus: number; code: string; message: string }
> {
  const db = getAdminDb();
  const nowMs = Date.now();
  const { hunter } = input;

  if (hunter.status !== 'ALIVE') {
    return { ok: false, httpStatus: 403, code: 'HUNTER_NOT_ALIVE', message: 'Only ALIVE players can submit photo-tags.' };
  }
  if (hunter.isRestricted) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'HUNTER_RESTRICTED_OR_EXEMPT',
      message: 'You are restricted in a Red Zone hold and cannot submit photo-tags.',
    };
  }
  if (hunter.safeZoneExemptUntilMs && hunter.safeZoneExemptUntilMs > nowMs) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'HUNTER_RESTRICTED_OR_EXEMPT',
      message: 'Tagging is disabled during your temporary Safe Zone exemption.',
    };
  }

  const [gs, settings, zones, sectorMap, hunterLastLoc] = await Promise.all([
    getOrInitGameState(),
    getOrInitGpsSettings(),
    getAllGeoZones(),
    getSectorMap(),
    getLocationStore().getPlayerLocation(hunter.playerId),
  ]);

  if (!TAG_ALLOWED_PHASES.has(gs.phase)) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'PHASE_NOT_ACTIVE',
      message: 'Photo-tagging is paused or inactive right now.',
    };
  }

  const cfg: PhotoTagConfig = { ...DEFAULT_PHOTO_TAG_CONFIG, ...(gs.photoTagConfig ?? {}) };

  // Validate binary image bytes via shared validator (<= 190 KB, JPEG/WebP only, live-camera only!)
  const validated = validateEvidenceUpload({
    evidence: input.evidence,
    settings: {
      complianceEvidenceEnabled: true,
      complianceAllowFileUpload: false,
      compliancePhotoRequiredForBackQr: false,
      marshalCanViewEvidencePhotos: true,
    },
    actorRole: 'PLAYER',
    allowDemoSynthetic: input.allowDemoSynthetic,
  });
  if (!validated.ok) {
    return { ok: false, httpStatus: validated.httpStatus, code: validated.code, message: validated.message };
  }

  // Pending count limit (max 3 per hunter)
  const pendingSnap = await db
    .collection('photo_tags')
    .where('hunterPlayerId', '==', hunter.playerId)
    .where('status', '==', 'PENDING')
    .get();
  if (pendingSnap.size >= cfg.maxPendingPerHunter && !input.allowDemoSynthetic) {
    return {
      ok: false,
      httpStatus: 429,
      code: 'TOO_MANY_PENDING_CAPTURES',
      message: `You already have ${pendingSnap.size} pending captures awaiting review.`,
    };
  }

  // Resolve claimed target by publicCode (BLK-XXX)
  let claimedTarget: PlayerAdminDoc | null = null;
  if (input.claimedTargetPublicCode) {
    const tSnap = await db
      .collection('players_admin')
      .where('publicCode', '==', input.claimedTargetPublicCode.toUpperCase())
      .limit(1)
      .get();
    if (!tSnap.empty) {
      claimedTarget = tSnap.docs[0].data() as PlayerAdminDoc;
      if (claimedTarget.playerId === hunter.playerId) {
        return { ok: false, httpStatus: 400, code: 'SELF_TAG', message: 'You cannot photo-tag yourself.' };
      }
      if (claimedTarget.status === 'ELIMINATED' || claimedTarget.status === 'DISQUALIFIED') {
        return {
          ok: false,
          httpStatus: 409,
          code: 'TARGET_ALREADY_OUT',
          message: `${claimedTarget.publicCode} is already eliminated.`,
        };
      }
    }
  }

  // Duplicate hash check
  const dupSnap = await db
    .collection('photo_tag_evidence')
    .where('sha256Hash', '==', validated.sha256Hash)
    .limit(1)
    .get();
  const duplicateOfPhotoTagId = dupSnap.empty ? null : dupSnap.docs[0].id;

  // Bind GPS + client/server mismatch check + zone clearance
  const conflictFlags: PhotoTagConflictFlag[] = [];
  if (duplicateOfPhotoTagId) conflictFlags.push('DUPLICATE_PHOTO_HASH');

  let mismatchMeters: number | null = null;
  if (
    input.clientGps &&
    hunterLastLoc &&
    input.clientGps.accuracyMeters <= 30 &&
    hunterLastLoc.accuracyMeters <= 30
  ) {
    mismatchMeters = Math.round(haversineMeters(input.clientGps, hunterLastLoc));
    if (mismatchMeters > cfg.clientServerGpsMismatchMeters) {
      conflictFlags.push('GPS_CLIENT_SERVER_MISMATCH');
    }
  }

  const lockedSectorIds = new Set(
    Array.from(sectorMap.values())
      .filter((s) => s.status === 'LOCKED')
      .map((s) => s.id)
  );
  const useClient =
    Boolean(input.clientGps) &&
    (mismatchMeters === null || mismatchMeters <= cfg.clientServerGpsMismatchMeters);
  const authPt = useClient
    ? { lat: input.clientGps!.lat, lng: input.clientGps!.lng, acc: input.clientGps!.accuracyMeters, src: 'CLIENT_CAPTURE' as const }
    : hunterLastLoc
      ? { lat: hunterLastLoc.lat, lng: hunterLastLoc.lng, acc: hunterLastLoc.accuracyMeters, src: 'SERVER_LAST_FIX' as const }
      : null;

  let zoneStatus: PhotoTagDoc['hunterGps']['zoneStatus'] = 'UNKNOWN';
  let zoneName: string | null = null;
  if (authPt) {
    const evalZ = evaluateConcentricZones({
      point: { lat: authPt.lat, lng: authPt.lng },
      accuracyMeters: authPt.acc,
      zones,
      lockedSectorIds,
      exemptFromSafeZones: false,
      settings,
    });
    if (evalZ.status === 'INNER_BREACH') {
      zoneName = evalZ.zoneName;
      zoneStatus =
        evalZ.zoneType === 'SAFE_ZONE'
          ? 'SAFE_ZONE'
          : evalZ.zoneType === 'PLAY_BOUNDARY'
            ? 'OUTSIDE_BOUNDARY'
            : 'RED_ZONE';
      conflictFlags.push('HUNTER_IN_INVALID_ZONE');
    } else if (evalZ.status === 'YELLOW_BUFFER') {
      zoneName = evalZ.sourceZoneName;
      zoneStatus = 'YELLOW_BUFFER';
    } else if (evalZ.status === 'CLEAR') {
      zoneStatus = 'CLEAR';
    }
  }

  // Target zone & exemption snapshot
  let targetLastKnownZone: PhotoTagDoc['targetLastKnownZone'] = null;
  if (claimedTarget) {
    const tLoc = await getLocationStore().getPlayerLocation(claimedTarget.playerId);
    const tExempt = Boolean(
      (claimedTarget.safeZoneExemptUntilMs && claimedTarget.safeZoneExemptUntilMs > nowMs) ||
        (claimedTarget.livenessExemptUntilMs && claimedTarget.livenessExemptUntilMs > nowMs)
    );
    const tDist =
      authPt && tLoc ? Math.round(haversineMeters(authPt, tLoc)) : null;
    if (tExempt || claimedTarget.isRestricted) {
      conflictFlags.push('TARGET_IN_SAFE_OR_EXEMPT');
    }
    targetLastKnownZone = {
      zoneStatus: tExempt ? 'EXEMPT' : claimedTarget.isRestricted ? 'RESTRICTED' : tLoc ? 'TRACKED' : 'UNKNOWN',
      zoneName: null,
      isExempt: tExempt,
      isRestricted: Boolean(claimedTarget.isRestricted),
      distanceFromHunterMeters: tDist,
    };
  }

  // Conflict detection across pending/escalated captures (indexed queries only!)
  const relatedConflictTagIds: string[] = [];
  const tagRef = db.collection('photo_tags').doc();
  if (claimedTarget) {
    const [asTargetSnap, fromTargetSnap] = await Promise.all([
      db
        .collection('photo_tags')
        .where('claimedTargetPlayerId', '==', claimedTarget.playerId)
        .where('status', '==', 'PENDING')
        .get(),
      db
        .collection('photo_tags')
        .where('hunterPlayerId', '==', claimedTarget.playerId)
        .where('status', '==', 'PENDING')
        .get(),
    ]);
    const others = [...asTargetSnap.docs, ...fromTargetSnap.docs].map((d) => d.data() as PhotoTagDoc);
    const cRes = detectConflictsBetween({
      current: {
        hunterPlayerId: hunter.playerId,
        claimedTargetPlayerId: claimedTarget.playerId,
        serverReceivedAtMs: nowMs,
      },
      others,
      conflictWindowSeconds: cfg.conflictWindowSeconds,
    });
    for (const f of cRes.flags) {
      if (!conflictFlags.includes(f)) conflictFlags.push(f);
    }
    relatedConflictTagIds.push(...cRes.mutualIds, ...cRes.multiHunterIds);
  }

  const tagDoc: PhotoTagDoc = {
    id: tagRef.id,
    hunterPlayerId: hunter.playerId,
    hunterPublicCode: hunter.publicCode || formatPublicCode(hunter.badgeNumber),
    hunterDisplayName: hunter.displayName,
    claimedTargetPlayerId: claimedTarget?.playerId ?? null,
    claimedTargetPublicCode: claimedTarget
      ? claimedTarget.publicCode || formatPublicCode(claimedTarget.badgeNumber)
      : input.claimedTargetPublicCode ?? null,
    claimedTargetDisplayName: claimedTarget?.displayName ?? null,
    resolvedTargetPlayerId: null,
    resolvedTargetPublicCode: null,
    serverReceivedAtMs: nowMs,
    clientCapturedAtMs: input.clientCapturedAtMs,
    phaseAtCapture: gs.phase,
    roundNumber: gs.currentRoundNumber ?? 1,
    waveNumberAtCapture: gs.activeWave?.status === 'ACTIVE' ? gs.activeWave.waveNumber : null,
    waveStartedAtMs: gs.activeWave?.status === 'ACTIVE' ? gs.activeWave.startedAtMs : null,
    hunterGps: {
      lat: authPt?.lat ?? null,
      lng: authPt?.lng ?? null,
      accuracyMeters: authPt ? Math.round(authPt.acc) : null,
      source: authPt?.src ?? 'NONE',
      serverFixDistanceMismatchMeters: mismatchMeters,
      zoneStatus,
      zoneName,
    },
    targetLastKnownZone,
    imageMimeType: validated.mimeType,
    imageByteSize: validated.byteSize,
    imageWidth: validated.width,
    imageHeight: validated.height,
    imageSha256Short: validated.sha256Short,
    duplicateOfPhotoTagId,
    status: 'PENDING',
    rejectReason: null,
    dqAction: null,
    conflictFlags,
    relatedConflictTagIds: Array.from(new Set(relatedConflictTagIds)),
    note: (input.note || '').trim().slice(0, 160),
    lease: null,
    reviewedByActorId: null,
    reviewedByRole: null,
    reviewedAtMs: null,
    reviewNote: null,
    evidencePurgedAtMs: null,
    isDemo: Boolean(hunter.isDemo || input.allowDemoSynthetic),
  };

  const evDoc: PhotoTagEvidenceDoc = {
    tagId: tagRef.id,
    mimeType: validated.mimeType,
    imageBase64: validated.imageBase64,
    byteSize: validated.byteSize,
    width: validated.width,
    height: validated.height,
    sha256Hash: validated.sha256Hash,
    uploadedByPlayerId: hunter.playerId,
    uploadedAtMs: nowMs,
    isDemo: tagDoc.isDemo,
  };

  const batch = db.batch();
  batch.set(tagRef, tagDoc);
  batch.set(db.collection('photo_tag_evidence').doc(tagRef.id), evDoc);

  // Back-annotate related conflict captures atomically
  for (const relId of tagDoc.relatedConflictTagIds.slice(0, 6)) {
    const isMutual = conflictFlags.includes('MUTUAL_CAPTURE_RACE');
    batch.set(
      db.collection('photo_tags').doc(relId),
      {
        conflictFlags: Array.from(
          new Set([isMutual ? 'MUTUAL_CAPTURE_RACE' : 'MULTI_HUNTER_SAME_TARGET'])
        ),
        relatedConflictTagIds: Array.from(new Set([tagRef.id])),
      },
      { merge: true }
    );
  }
  await batch.commit();

  // Notify hunter live feed & anomaly alerts asynchronously
  await appendHunterRecentTag(hunter.uid, {
    id: tagDoc.id,
    claimedPublicCode: tagDoc.claimedTargetPublicCode,
    status: 'PENDING',
    rejectReasonLabel: null,
    serverReceivedAtMs: nowMs,
    reviewedAtMs: null,
  }).catch(() => undefined);

  if (duplicateOfPhotoTagId) {
    await recordAnomalyAlert(
      {
        type: 'PHOTO_TAG_DUPLICATE_HASH',
        severity: 'HIGH',
        summary: `${hunter.displayName} submitted a duplicate photo-tag image hash.`,
        playerIds: [hunter.playerId],
        playerNames: [hunter.displayName],
        metadata: { tagId: tagRef.id, duplicateOfPhotoTagId },
      },
      nowMs
    ).catch(() => undefined);
  }
  if (mismatchMeters !== null && mismatchMeters > cfg.clientServerGpsMismatchMeters) {
    await recordAnomalyAlert(
      {
        type: 'PHOTO_TAG_GPS_MISMATCH',
        severity: 'MEDIUM',
        summary: `${hunter.displayName} photo-tag GPS mismatched server fix by ${mismatchMeters}m.`,
        playerIds: [hunter.playerId],
        playerNames: [hunter.displayName],
        metadata: { tagId: tagRef.id, mismatchMeters },
      },
      nowMs
    ).catch(() => undefined);
  }

  await writeAuditLog({
    action: 'PHOTO_TAG_SUBMITTED',
    actorRole: 'PLAYER',
    actorId: hunter.uid || hunter.playerId,
    actorLabel: hunter.displayName,
    subjectPlayerId: hunter.playerId,
    targetPlayerId: claimedTarget?.playerId ?? null,
    metadata: {
      tagId: tagRef.id,
      claimedPublicCode: tagDoc.claimedTargetPublicCode,
      zoneStatus,
      conflictFlags,
      byteSize: validated.byteSize,
    },
  }).catch(() => undefined);

  return { ok: true, tag: tagDoc, cooldownSeconds: cfg.submitCooldownSeconds };
}

/**
 * Atomic approval (zero 100-doc `players_admin` scans!).
 * Handles race-order guard, victory check (`2 -> FINALE_1V1`, `1 -> ENDED`),
 * `APEX_STRIKE` using `serverReceivedAtMs`, and post-approval supersede sweep.
 */
export async function decidePhotoTag(input: {
  tagId: string;
  decision: 'APPROVE' | 'REJECT' | 'ESCALATE' | 'ISSUE_DQ';
  resolvedTargetPublicCode?: string;
  rejectReason?: PhotoTagRejectReason;
  dqTargetRole?: 'TARGET' | 'HUNTER';
  dqReason?: PhotoTagDqReason;
  reviewNote?: string;
  overrideEarlierConflict?: boolean;
  actorId: string;
  actorRole: PhotoTagReviewerRole;
  actorLabel: string;
}): Promise<
  | {
      ok: true;
      status: PhotoTagDoc['status'];
      message: string;
      supersededCount?: number;
      gameEnded?: boolean;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
      earlierConflict?: { id: string; deltaMs: number };
    }
> {
  const db = getAdminDb();
  const nowMs = Date.now();
  const tagRef = db.collection('photo_tags').doc(input.tagId);
  const tagSnap = await tagRef.get();
  if (!tagSnap.exists) {
    return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Photo-tag not found.' };
  }
  const tag = tagSnap.data() as PhotoTagDoc;
  if (tag.status !== 'PENDING' && tag.status !== 'ESCALATED') {
    return {
      ok: false,
      httpStatus: 409,
      code: 'ALREADY_REVIEWED',
      message: `Capture already marked ${tag.status}.`,
    };
  }

  const gs = await getOrInitGameState();
  const cfg: PhotoTagConfig = { ...DEFAULT_PHOTO_TAG_CONFIG, ...(gs.photoTagConfig ?? {}) };

  if (input.decision === 'ESCALATE') {
    await tagRef.set(
      {
        status: 'ESCALATED',
        reviewedByActorId: input.actorId,
        reviewedByRole: input.actorRole,
        reviewedAtMs: nowMs,
        reviewNote: input.reviewNote || 'Escalated to Admin desk.',
        lease: null,
      },
      { merge: true }
    );
    return { ok: true, status: 'ESCALATED', message: 'Escalated to Admin desk.' };
  }

  if (input.decision === 'REJECT') {
    const reason: PhotoTagRejectReason = input.rejectReason ?? 'OTHER';
    await tagRef.set(
      {
        status: 'REJECTED',
        rejectReason: reason,
        reviewedByActorId: input.actorId,
        reviewedByRole: input.actorRole,
        reviewedAtMs: nowMs,
        reviewNote: input.reviewNote || null,
        lease: null,
      },
      { merge: true }
    );

    const hSnap = await db.collection('players_admin').doc(tag.hunterPlayerId).get();
    if (hSnap.exists) {
      const h = hSnap.data() as PlayerAdminDoc;
      await appendHunterRecentTag(h.uid, {
        id: tag.id,
        claimedPublicCode: tag.claimedTargetPublicCode,
        status: 'REJECTED',
        rejectReasonLabel: PHOTO_TAG_REJECT_LABELS[reason],
        serverReceivedAtMs: tag.serverReceivedAtMs,
        reviewedAtMs: nowMs,
      }).catch(() => undefined);
    }

    await writeAuditLog({
      action: 'PHOTO_TAG_REJECTED',
      actorRole: input.actorRole,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      subjectPlayerId: tag.hunterPlayerId,
      metadata: { tagId: tag.id, reason, reviewNote: input.reviewNote },
    }).catch(() => undefined);

    return { ok: true, status: 'REJECTED', message: `Rejected (${PHOTO_TAG_REJECT_LABELS[reason]}).` };
  }

  if (input.decision === 'ISSUE_DQ') {
    if (input.actorRole !== 'ADMIN' && !cfg.allowReviewerDirectDq) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'ADMIN_ONLY_DQ',
        message: 'Direct DQ requires Admin role — click Escalate [E] instead.',
      };
    }
    const role = input.dqTargetRole ?? 'TARGET';
    const accusedId =
      role === 'HUNTER' ? tag.hunterPlayerId : tag.claimedTargetPlayerId;
    if (!accusedId) {
      return { ok: false, httpStatus: 400, code: 'NO_TARGET', message: 'Select target bib before issuing DQ.' };
    }

    const dqOut = await db.runTransaction(async (tx) => {
      const gsS = await tx.get(gameStateRef());
      const curGs = gsS.data() as GameStatePublic;
      const aRef = db.collection('players_admin').doc(accusedId);
      const aSnap = await tx.get(aRef);
      if (!aSnap.exists) return null;
      const accused = aSnap.data() as PlayerAdminDoc;
      const wasAlive = accused.status === 'ALIVE';
      const nextAlive = wasAlive ? Math.max(0, (curGs.aliveCount ?? 1) - 1) : curGs.aliveCount ?? 0;

      tx.set(
        aRef,
        {
          status: 'DISQUALIFIED',
          eliminatedAtMs: nowMs,
          eliminatedByName: `DQ — ${input.dqReason ?? 'OTHER'}`,
          eliminationMethod: 'ADMIN_DQ',
          gpsOffExpiresAtMs: null,
          yellowZoneState: null,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      if (accused.uid) {
        tx.set(
          db.collection('players_private').doc(accused.uid),
          { status: 'DISQUALIFIED', updatedAtMs: nowMs },
          { merge: true }
        );
      }
      tx.set(
        tagRef,
        {
          status: 'DQ_ISSUED',
          dqAction: {
            targetRole: role,
            reason: input.dqReason ?? 'OTHER',
            issuedAtMs: nowMs,
          },
          reviewedByActorId: input.actorId,
          reviewedByRole: input.actorRole,
          reviewedAtMs: nowMs,
          reviewNote: input.reviewNote || null,
          lease: null,
        },
        { merge: true }
      );
      tx.set(
        gameStateRef(),
        { aliveCount: nextAlive, serverTimeMs: nowMs, updatedAtMs: nowMs },
        { merge: true }
      );
      return accused.displayName;
    });

    if (!dqOut) return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Accused player missing.' };
    invalidateCache(CACHE_KEYS.GAME_STATE);

    await writeAuditLog({
      action: 'PHOTO_TAG_DQ_ISSUED',
      actorRole: input.actorRole,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      subjectPlayerId: accusedId,
      metadata: { tagId: tag.id, role, reason: input.dqReason ?? 'OTHER' },
    }).catch(() => undefined);

    return { ok: true, status: 'DQ_ISSUED', message: `DQ issued to ${dqOut} (${input.dqReason ?? 'OTHER'}).` };
  }

  // ---------------- APPROVE ----------------
  let resolvedTargetId = tag.claimedTargetPlayerId;
  let resolvedTargetCode = tag.claimedTargetPublicCode;
  if (input.resolvedTargetPublicCode) {
    const tSnap = await db
      .collection('players_admin')
      .where('publicCode', '==', input.resolvedTargetPublicCode.toUpperCase())
      .limit(1)
      .get();
    if (tSnap.empty) {
      return {
        ok: false,
        httpStatus: 404,
        code: 'TARGET_NOT_FOUND',
        message: `No player found with bib ${input.resolvedTargetPublicCode}.`,
      };
    }
    const found = tSnap.docs[0].data() as PlayerAdminDoc;
    resolvedTargetId = found.playerId;
    resolvedTargetCode = found.publicCode || formatPublicCode(found.badgeNumber);
  }

  if (!resolvedTargetId) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'TARGET_REQUIRED',
      message: 'Assign the target bib (BLK-XXX) before approving.',
    };
  }
  if (resolvedTargetId === tag.hunterPlayerId) {
    return { ok: false, httpStatus: 400, code: 'SELF_TAG', message: 'Cannot approve self-elimination.' };
  }

  // Race guard against earlier unresolved captures
  if (!input.overrideEarlierConflict) {
    const [earlierA, earlierB] = await Promise.all([
      db
        .collection('photo_tags')
        .where('claimedTargetPlayerId', '==', resolvedTargetId)
        .where('status', '==', 'PENDING')
        .get(),
      db
        .collection('photo_tags')
        .where('hunterPlayerId', '==', resolvedTargetId)
        .where('status', '==', 'PENDING')
        .get(),
    ]);
    const candidates = [...earlierA.docs, ...earlierB.docs].map((d) => d.data() as PhotoTagDoc);
    const conflict = findEarlierPendingConflict({
      currentId: tag.id,
      currentServerReceivedAtMs: tag.serverReceivedAtMs,
      hunterPlayerId: tag.hunterPlayerId,
      resolvedTargetPlayerId: resolvedTargetId,
      candidates,
    });
    if (conflict) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'EARLIER_CONFLICT_PENDING',
        message: `Earlier capture (${Math.round(conflict.deltaMs)}ms earlier) involves one of these players. Review it first.`,
        earlierConflict: conflict,
      };
    }
  }

  const txOut = await db.runTransaction(async (tx) => {
    const gsS = await tx.get(gameStateRef());
    const curGs = gsS.data() as GameStatePublic;
    const hRef = db.collection('players_admin').doc(tag.hunterPlayerId);
    const tRef = db.collection('players_admin').doc(resolvedTargetId!);
    const [hSnap, tSnap] = await Promise.all([tx.get(hRef), tx.get(tRef)]);
    if (!hSnap.exists || !tSnap.exists) {
      return { ok: false as const, httpStatus: 404, code: 'NOT_FOUND', message: 'Player missing.' };
    }
    const hunter = hSnap.data() as PlayerAdminDoc;
    const target = tSnap.data() as PlayerAdminDoc;

    if (hunter.status !== 'ALIVE') {
      return { ok: false as const, httpStatus: 409, code: 'HUNTER_ALREADY_OUT', message: 'Hunter is no longer ALIVE.' };
    }
    if (target.status !== 'ALIVE') {
      return { ok: false as const, httpStatus: 409, code: 'TARGET_ALREADY_OUT', message: 'Target is already eliminated.' };
    }

    const nextAlive = Math.max(0, (curGs.aliveCount ?? 1) - 1);
    const nextPhase =
      nextAlive <= 1 ? 'ENDED' : nextAlive === 2 ? 'FINALE_1V1' : curGs.phase;
    const gameEnded = nextAlive <= 1;

    // APEX_STRIKE uses capture serverReceivedAtMs - waveStartedAtMs!
    const apexSec = computeApexStrikeFromCapture({
      waveStartedAtMs: tag.waveStartedAtMs,
      serverReceivedAtMs: tag.serverReceivedAtMs,
    });
    const betterApex =
      apexSec !== null &&
      (hunter.fastestWaveTagSeconds === null ||
        hunter.fastestWaveTagSeconds === undefined ||
        apexSec < hunter.fastestWaveTagSeconds);

    const newTags = (hunter.tagsCount ?? 0) + 1;

    tx.set(
      hRef,
      {
        tagsCount: newTags,
        lastTagAtMs: tag.serverReceivedAtMs,
        ...(betterApex
          ? { fastestWaveTagSeconds: apexSec, fastestWaveTagNumber: tag.waveNumberAtCapture }
          : {}),
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    tx.set(
      tRef,
      {
        status: 'ELIMINATED',
        eliminatedAtMs: tag.serverReceivedAtMs,
        eliminatedById: hunter.playerId,
        eliminatedByName: hunter.displayName,
        eliminationMethod: 'PHOTO_TAG',
        yellowZoneState: null,
        gpsOffExpiresAtMs: null,
        pendingLivenessReview: false,
        pendingLivenessReason: null,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    tx.set(
      tagRef,
      {
        status: 'APPROVED',
        resolvedTargetPlayerId: target.playerId,
        resolvedTargetPublicCode: target.publicCode || formatPublicCode(target.badgeNumber),
        reviewedByActorId: input.actorId,
        reviewedByRole: input.actorRole,
        reviewedAtMs: nowMs,
        reviewNote: input.reviewNote || null,
        lease: null,
      },
      { merge: true }
    );

    tx.set(
      gameStateRef(),
      {
        aliveCount: nextAlive,
        totalEliminations: (curGs.totalEliminations ?? 0) + 1,
        phase: nextPhase,
        ...(gameEnded
          ? {
              gameEndedAtMs: nowMs,
              winnerPlayerId: hunter.playerId,
              winnerDisplayName: hunter.displayName,
            }
          : {}),
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    if (hunter.uid) {
      tx.set(
        db.collection('players_private').doc(hunter.uid),
        { tagsCount: newTags, updatedAtMs: nowMs },
        { merge: true }
      );
    }
    if (target.uid) {
      tx.set(
        db.collection('players_private').doc(target.uid),
        {
          status: 'ELIMINATED',
          eliminationPhotoTagSummary: {
            eliminatedByPublicCode:
              curGs.attributionMode === 'FULL'
                ? hunter.publicCode || formatPublicCode(hunter.badgeNumber)
                : null,
            eliminatedByName: curGs.attributionMode === 'FULL' ? hunter.displayName : null,
            serverReceivedAtMs: tag.serverReceivedAtMs,
            zoneName: tag.hunterGps.zoneName,
          },
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
    }

    return {
      ok: true as const,
      hunterUid: hunter.uid,
      hunterName: hunter.displayName,
      targetName: target.displayName,
      targetId: target.playerId,
      attributionMode: curGs.attributionMode,
      gameEnded,
    };
  });

  if (!txOut.ok) {
    return {
      ok: false,
      httpStatus: txOut.httpStatus,
      code: txOut.code,
      message: txOut.message,
    };
  }

  invalidateCache(CACHE_KEYS.GAME_STATE);

  // Auto-supersede later pending captures involving eliminated target
  let supersededCount = 0;
  if (cfg.autoSupersedeLaterPending) {
    const [laterTargeting, laterByTarget] = await Promise.all([
      db
        .collection('photo_tags')
        .where('claimedTargetPlayerId', '==', txOut.targetId)
        .where('status', '==', 'PENDING')
        .get(),
      db
        .collection('photo_tags')
        .where('hunterPlayerId', '==', txOut.targetId)
        .where('status', '==', 'PENDING')
        .get(),
    ]);
    const batch = db.batch();
    for (const d of laterTargeting.docs) {
      if (d.id === tag.id) continue;
      batch.set(
        d.ref,
        {
          status: 'SUPERSEDED',
          rejectReason: 'SUPERSEDED_BY_EARLIER_CAPTURE',
          reviewedAtMs: nowMs,
          lease: null,
        },
        { merge: true }
      );
      supersededCount++;
    }
    for (const d of laterByTarget.docs) {
      if (d.id === tag.id) continue;
      const other = d.data() as PhotoTagDoc;
      if (other.serverReceivedAtMs > tag.serverReceivedAtMs) {
        batch.set(
          d.ref,
          {
            status: 'SUPERSEDED',
            rejectReason: 'SUPERSEDED_HUNTER_ELIMINATED',
            reviewedAtMs: nowMs,
            lease: null,
          },
          { merge: true }
        );
        supersededCount++;
      }
    }
    if (supersededCount > 0) await batch.commit();
  }

  await appendHunterRecentTag(txOut.hunterUid, {
    id: tag.id,
    claimedPublicCode: resolvedTargetCode,
    status: 'APPROVED',
    rejectReasonLabel: null,
    serverReceivedAtMs: tag.serverReceivedAtMs,
    reviewedAtMs: nowMs,
  }).catch(() => undefined);

  await addPublicEvent(
    {
      type: 'ELIMINATION',
      message: formatPublicEliminationMessage({
        hunterName: txOut.hunterName,
        targetName: txOut.targetName,
        sectorName: tag.hunterGps.zoneName,
        attributionMode: txOut.attributionMode,
        gameEnded: txOut.gameEnded,
        postGameRevealUnlocked: false,
      }),
      attributionState: txOut.attributionMode,
    },
    nowMs
  ).catch(() => undefined);

  await writeAuditLog({
    action: 'PHOTO_TAG_APPROVED',
    actorRole: input.actorRole,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    subjectPlayerId: tag.hunterPlayerId,
    targetPlayerId: txOut.targetId,
    metadata: { tagId: tag.id, supersededCount, gameEnded: txOut.gameEnded },
  }).catch(() => undefined);

  return {
    ok: true,
    status: 'APPROVED',
    message: txOut.gameEnded
      ? `CHAMPION CROWNED: ${txOut.hunterName}!`
      : `Approved — ${txOut.targetName} eliminated (+1 to ${txOut.hunterName}).`,
    supersededCount,
    gameEnded: txOut.gameEnded,
  };
}

export async function revertApprovedPhotoTag(input: {
  tagId: string;
  actorId: string;
  actorLabel: string;
  note?: string;
}): Promise<{ ok: true; message: string } | { ok: false; httpStatus: number; message: string }> {
  const db = getAdminDb();
  const nowMs = Date.now();
  const tagRef = db.collection('photo_tags').doc(input.tagId);

  const out = await db.runTransaction(async (tx) => {
    const tSnap = await tx.get(tagRef);
    if (!tSnap.exists) return { ok: false as const, httpStatus: 404, message: 'Photo-tag not found.' };
    const tag = tSnap.data() as PhotoTagDoc;
    if (tag.status !== 'APPROVED' || !tag.resolvedTargetPlayerId) {
      return { ok: false as const, httpStatus: 409, message: 'Only APPROVED tags can be reverted.' };
    }

    const gsS = await tx.get(gameStateRef());
    const curGs = gsS.data() as GameStatePublic;
    const hRef = db.collection('players_admin').doc(tag.hunterPlayerId);
    const vRef = db.collection('players_admin').doc(tag.resolvedTargetPlayerId);
    const [hSnap, vSnap] = await Promise.all([tx.get(hRef), tx.get(vRef)]);
    if (!hSnap.exists || !vSnap.exists) {
      return { ok: false as const, httpStatus: 404, message: 'Player missing.' };
    }
    const hunter = hSnap.data() as PlayerAdminDoc;
    const victim = vSnap.data() as PlayerAdminDoc;

    const nextAlive = (curGs.aliveCount ?? 0) + 1;
    const nextTags = Math.max(0, (hunter.tagsCount ?? 1) - 1);
    const nextPhase =
      curGs.phase === 'ENDED' || (curGs.phase === 'FINALE_1V1' && nextAlive > 2)
        ? 'OPEN_HUNT'
        : curGs.phase;

    tx.set(hRef, { tagsCount: nextTags, updatedAtMs: nowMs }, { merge: true });
    tx.set(
      vRef,
      {
        status: 'ALIVE',
        eliminatedAtMs: null,
        eliminatedById: null,
        eliminatedByName: null,
        eliminationMethod: null,
        livenessExemptUntilMs: nowMs + 60_000, // 60s recovery buffer
        livenessExemptReason: 'MARSHAL_DESK',
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    tx.set(
      tagRef,
      {
        status: 'REVERTED_BY_ADMIN',
        reviewedByActorId: input.actorId,
        reviewedByRole: 'ADMIN',
        reviewedAtMs: nowMs,
        reviewNote: input.note || 'Reverted by Admin.',
      },
      { merge: true }
    );
    tx.set(
      gameStateRef(),
      {
        aliveCount: nextAlive,
        totalEliminations: Math.max(0, (curGs.totalEliminations ?? 1) - 1),
        phase: nextPhase,
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    if (hunter.uid) {
      tx.set(db.collection('players_private').doc(hunter.uid), { tagsCount: nextTags }, { merge: true });
    }
    if (victim.uid) {
      tx.set(
        db.collection('players_private').doc(victim.uid),
        { status: 'ALIVE', eliminationPhotoTagSummary: null },
        { merge: true }
      );
    }

    return { ok: true as const, victimName: victim.displayName, hunterName: hunter.displayName };
  });

  if (!out.ok) return out;
  invalidateCache(CACHE_KEYS.GAME_STATE);

  await writeAuditLog({
    action: 'PHOTO_TAG_REVERTED',
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    metadata: { tagId: input.tagId, note: input.note },
  }).catch(() => undefined);

  return {
    ok: true,
    message: `Reverted — ${out.victimName} restored ALIVE (60s grace), ${out.hunterName} -1 tag.`,
  };
}

export async function purgePhotoTagEvidence(): Promise<number> {
  const db = getAdminDb();
  const nowMs = Date.now();
  let deletedCount = 0;

  for (let round = 0; round < 10; round++) {
    const snap = await db.collection('photo_tag_evidence').limit(350).get();
    if (snap.empty) break;
    const batch = db.batch();
    for (const d of snap.docs) {
      batch.delete(d.ref);
      batch.set(
        db.collection('photo_tags').doc(d.id),
        { evidencePurgedAtMs: nowMs },
        { merge: true }
      );
      deletedCount++;
    }
    await batch.commit();
    if (snap.size < 350) break;
  }
  return deletedCount;
}
