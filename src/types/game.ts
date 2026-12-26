// ==============================================================================
// BLACKOUT // PRAVAH 2027 (SKIT JAIPUR) — CORE DOMAIN TYPES
// ==============================================================================

export type GamePhase =
  | 'LOBBY'
  | 'HEAD_START'
  | 'OPEN_HUNT'
  | 'SHRINKING_ZONE'
  | 'FINALE_1V1'
  | 'PAUSED'
  | 'ENDED';

export type AttributionMode = 'ANONYMIZED' | 'FULL' | 'DELAYED';

export type SectorStatus = 'ACTIVE' | 'CLOSING_SOON' | 'LOCKED';

export type PlayerStatus =
  | 'REGISTERED'
  | 'CHECKED_IN'
  | 'ALIVE'
  | 'ELIMINATED'
  | 'DISQUALIFIED';

export type EliminationMethod =
  | 'QR'
  | 'CODE'
  | 'MARSHAL_MANUAL'
  | 'ADMIN_DQ'
  | 'ADMIN_FORFEIT_TAG'
  | 'RED_ZONE_ELIMINATION'
  | 'SAFE_ZONE_VIOLATION'
  | 'YELLOW_ZONE_TIMEOUT'
  | 'GPS_OFF_TIMEOUT'
  | 'OFFLINE_TIMEOUT'
  | 'APP_CLOSED_TIMEOUT'
  | 'PHOTO_TAG';

export type AnnouncementLevel = 'INFO' | 'WARNING' | 'CRITICAL';

export type DisputeReason =
  | 'SAFE_ZONE'
  | 'SAFE_ZONE_GPS_DRIFT'
  | 'CONNECTION_OR_GPS_DROP'
  | 'PHOTO_TAG_APPEAL'
  | 'PHYSICAL_CONTACT'
  | 'ACCIDENTAL_SCAN'
  | 'OTHER';

export type DisputeStatus = 'OPEN' | 'UPHELD_REVERT' | 'DISMISSED';

export type PublicEventType =
  | 'ELIMINATION'
  | 'WAVE_START'
  | 'WAVE_END'
  | 'SECTOR_CHANGE'
  | 'PHASE_CHANGE'
  | 'DISQUALIFICATION'
  | 'ANNOUNCEMENT'
  | 'GAME_OVER'
  | 'DISPUTE_REVERT'
  | 'COMPLIANCE_REMINDER';

export type ComplianceSource = 'HUNTER_REPORT' | 'MARSHAL_SPOT';

export type ComplianceReason =
  | 'BACK_QR_REMOVED'
  | 'BACK_QR_COVERED_OR_BAG'
  | 'WALL_PINNING_BLOCK'
  | 'REFUSED_SCAN'
  | 'BADGE_TAMPERED'
  | 'BLOCKING_OR_SHIELD'
  | 'EXTERNAL_COLLUSION'
  | 'UNAUTHORIZED_TRACKER'
  | 'OTHER'
  // Legacy enum values kept for backward DB compatibility
  | 'WRISTBAND_REMOVED'
  | 'QR_COVERED_OR_HIDDEN';

export type AnomalyAlertType =
  | 'RAPID_TAG_BURST'
  | 'SECTOR_CLUSTER'
  | 'INSTANT_POST_UNLOCK_TAG'
  | 'SHARED_NETWORK_PATTERN'
  | 'EXCESSIVE_DEVICE_RESETS'
  | 'REVOKED_BADGE_SCAN_ATTEMPT'
  | 'REPEATED_CODE_LOCKOUTS'
  | 'REPEATED_DISPUTE_SPAM'
  | 'GPS_SPOOF_OR_TELEPORT'
  | 'GPS_PERMISSION_REVOKED'
  | 'RED_ZONE_REPEAT_OFFENDER'
  | 'SAFE_ZONE_LOW_ACCURACY_REVIEW'
  | 'DUAL_FINALIST_ZONE_VIOLATION'
  | 'DUPLICATE_COMPLIANCE_PHOTO'
  | 'YELLOW_ZONE_REPEAT_BAIT'
  | 'LIVENESS_REPEAT_FLAP'
  | 'DUPLICATE_PASS_SCAN_ATTEMPT'
  | 'REVOKED_PASS_SCAN_ATTEMPT'
  | 'PHOTO_TAG_GPS_MISMATCH'
  | 'PHOTO_TAG_DUPLICATE_HASH'
  | 'PHOTO_TAG_SPAM_REJECTS';

export type AnomalyAlertStatus = 'OPEN' | 'REVIEWED_OK' | 'ACTION_TAKEN';

export type AnomalySeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface AnomalyAlertDoc {
  id: string;
  type: AnomalyAlertType;
  severity: AnomalySeverity;
  status: AnomalyAlertStatus;
  summary: string;
  playerIds: string[];
  playerNames: string[];
  sectorId?: string | null;
  softHintOnly?: boolean;
  metadata: Record<string, unknown>;
  reviewedBy?: string | null;
  reviewNote?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export type CheckpointVerificationMode = 'PIN_REQUIRED' | 'STATIC_QR_ONLY';
export type MissedWaveActionMode = 'PREVIEW_CONFIRM' | 'AUTO_DQ';

export type ComplianceStatus =
  | 'OPEN'
  | 'WARNED'
  | 'RESOLVED_DISMISSED'
  | 'RESOLVED_DQ'
  | 'RESOLVED_FORFEIT_TAG';

export type ComplianceHistoryType =
  | 'WARNING'
  | 'DISMISSED_FALSE_REPORT'
  | 'DQ'
  | 'FORFEIT_OUT';

export interface ComplianceWarning {
  reportId: string;
  strikeNumber: number;
  reasonLabel: string;
  message: string;
  issuedAtMs: number;
  requiresAck: boolean;
  acknowledgedAtMs: number | null;
}

export interface PlayerPrivateWarning {
  warningId: string;
  strikeNumber: number;
  reasonLabel: string;
  message: string;
  issuedAtMs: number;
  requiresAck: boolean;
  acknowledgedAtMs: number | null;
}

export interface ComplianceHistoryEntry {
  reportId: string;
  type: ComplianceHistoryType;
  reason: string;
  issuedBy: string;
  atMs: number;
  note?: string;
}

/**
 * Server-only badge compliance / tamper report (`compliance_reports/{reportId}`).
 * Zero direct client access.
 */
export type ComplianceEvidenceMime = 'image/jpeg' | 'image/webp';
export type ComplianceEvidenceCaptureSource =
  | 'LIVE_CAMERA'
  | 'FILE_UPLOAD'
  | 'DEMO_SYNTHETIC';

export interface ComplianceEvidencePayload {
  mimeType: ComplianceEvidenceMime;
  base64: string;
  width: number;
  height: number;
  captureSource: ComplianceEvidenceCaptureSource;
}

export interface ComplianceEvidenceDoc {
  reportId: string;
  mimeType: ComplianceEvidenceMime;
  imageBase64: string; // raw base64 without data: prefix
  byteSize: number;
  width: number;
  height: number;
  sha256Hash: string;
  captureSource: ComplianceEvidenceCaptureSource;
  uploadedByRole: 'PLAYER' | 'MARSHAL' | 'ADMIN';
  uploadedById: string;
  phaseAtUpload: GamePhase;
  uploadedAtMs: number;
  isDemo: boolean;
}

export interface ComplianceEvidenceSettings {
  complianceEvidenceEnabled: boolean;
  compliancePhotoRequiredForBackQr: boolean;
  complianceAllowFileUpload: boolean;
  marshalCanViewEvidencePhotos: boolean;
}

export interface ComplianceReportDoc {
  id: string;
  source: ComplianceSource;
  reporterPlayerId: string | null; // null when MARSHAL_SPOT
  reporterMarshalId: string | null;
  accusedPlayerId: string;
  accusedDisplayName: string;
  hunterWasEliminatedSince: boolean;
  reason: ComplianceReason;
  severity?: 'NORMAL' | 'CRITICAL';
  sectorId: string | null;
  note: string;
  hasOfflineProof: boolean;
  hasEvidencePhoto?: boolean;
  evidenceMimeType?: ComplianceEvidenceMime | null;
  evidenceByteSize?: number | null;
  evidenceCaptureSource?: ComplianceEvidenceCaptureSource | null;
  evidenceSha256Short?: string | null;
  evidenceDuplicateOfReportId?: string | null;
  evidencePurgedAtMs?: number | null;
  phaseAtReport: GamePhase;
  status: ComplianceStatus;
  actionBy: string | null;
  actionNote: string | null;
  strikeNumberIssued: number | null;
  isDemo: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  resolvedAtMs: number | null;
}

export interface ComplianceReportView {
  id: string;
  source: ComplianceSource;
  reason: ComplianceReason;
  reasonLabel: string;
  severity?: 'NORMAL' | 'CRITICAL';
  sectorId: string | null;
  sectorName: string | null;
  note: string;
  hasOfflineProof: boolean;
  hasEvidencePhoto?: boolean;
  evidenceMimeType?: ComplianceEvidenceMime | null;
  evidenceByteSize?: number | null;
  evidenceCaptureSource?: ComplianceEvidenceCaptureSource | null;
  evidenceSha256Short?: string | null;
  evidenceDuplicateOfReportId?: string | null;
  evidencePurgedAtMs?: number | null;
  phaseAtReport: GamePhase;
  status: ComplianceStatus;
  actionBy: string | null;
  actionNote: string | null;
  strikeNumberIssued: number | null;
  hunterWasEliminatedSince: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  resolvedAtMs: number | null;
  accused: {
    playerId: string;
    badgeNumber: number;
    displayName: string;
    branch: string;
    year: string;
    status: PlayerStatus;
    badgeStrikes: number;
    activeWarningAcked: boolean | null;
    isDemo: boolean;
  };
  // Admin-only reporter snapshot (never included in Marshal payload or players_private)
  reporter?: {
    playerId: string | null;
    displayName: string | null;
    marshalId: string | null;
    status: PlayerStatus | null;
    stillHuntsAccused: boolean;
  };
}

export interface GameAnnouncement {
  id: string;
  text: string;
  level: AnnouncementLevel;
  createdAtMs: number;
}

export interface ActiveWaveSummary {
  waveId: string;
  waveNumber: number;
  status: 'ACTIVE' | 'CLOSED';
  announcedAtMs?: number;
  startedAtMs: number;
  endsAtMs: number;
  instructions: string;
  requireRotatingCode: boolean;
  verificationMode?: CheckpointVerificationMode;
  pinRotationSeconds?: number;
  requiresCheckpointScan?: boolean;
  isRapidPulse?: boolean;
  checkedInCount: number;
  totalActiveAtStart: number;
  exposedCount: number;
}

export interface LeaderboardEntry {
  playerId: string;
  rank: number;
  displayLabel: string; // Masked or real name depending on showLeaderboardNames
  branch: string;
  year: string;
  tagsCount: number;
  status: 'ALIVE' | 'ELIMINATED' | 'DISQUALIFIED';
}

export interface GameStatePublic {
  gameId: string;
  title: string;
  subtitle: string;
  phase: GamePhase;
  previousPhase: GamePhase | null;
  gameMode?: GameMode;
  eliminationMode?: EliminationMode;
  photoTagConfig?: PhotoTagConfig | null;
  pauseMode?: PauseMode | null;
  intermissionState?: IntermissionState | null;
  passConfig?: PassConfig | null;
  currentRoundNumber?: number;
  loopVersion?: number;
  phaseStartedAtMs: number;
  phaseEndsAtMs: number | null;
  gameStartedAtMs: number | null;
  gameEndedAtMs: number | null;
  activeWave: ActiveWaveSummary | null;
  aliveCount: number;
  totalCheckedIn: number;
  totalRegistered: number;
  totalEliminations: number;
  attributionMode: AttributionMode;
  showLeaderboardNames: boolean;
  postGameRevealUnlocked: boolean;
  missedWaveActionMode?: MissedWaveActionMode;
  autoDqAfterMissedWaves?: number;
  campusNatRelaxedIpLimits?: boolean;
  finalConvergenceMinutes?: number;
  pulseIntervalMinutes?: number;
  nextPulseAtMs?: number | null;
  announcement: GameAnnouncement | null;
  winnerPlayerId: string | null;
  winnerDisplayName: string | null;
  topHunterPlayerIds: string[];
  topHunterDisplayNames: string[];
  topHunterTags: number;
  safeZones: string[];
  leaderboard: LeaderboardEntry[];
  lastEventSectorId: string | null;
  lastEventAtMs: number | null;
  nextWaveScheduledAtMs?: number | null;
  activeReveal?: ActiveRevealSummary | null;
  gpsPublicConfig?: GpsPublicConfig | null;
  awardsPubliclyVisible?: boolean;
  storyHandleText?: string;
  storyEventLabel?: string;
  displayAwardsCarouselActive?: boolean;
  displayReplayActive?: boolean;
  replayPublished?: boolean;
  ghostMinDistanceMeters?: number;
  wavePreRollSeconds?: number;
  complianceSettings?: ComplianceEvidenceSettings;
  casterConfig?: CasterConfig;
  serverTimeMs: number;
  updatedAtMs: number;
}

// ==============================================================================
// LIVE GPS RADAR, WAVE GLOBAL REVEAL & RED ZONE RESTRICTION TYPES
// ==============================================================================

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface GeoBbox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export type GeoZoneType = 'RED_ZONE' | 'PLAY_BOUNDARY' | 'SAFE_ZONE' | 'YELLOW_ZONE';

export type YellowTimerPolicy =
  | 'RESUME_ON_QUICK_REENTRY'
  | 'CUMULATIVE_MATCH_BANK'
  | 'RESET_EACH_ENTRY';

export interface YellowZoneState {
  active: boolean;
  sourceZoneId: string;
  sourceZoneName: string;
  sourceZoneType: GeoZoneType;
  startedAtMs: number;
  expiresAtMs: number;
  durationSeconds: number;
  frozenRemainingMs: number | null;
  escapeBearingDeg: number | null;
  escapeDistanceMeters: number | null;
  escapeCardinal: string | null;
  accuracyMeters: number;
}

export type GeoZoneEnforcementOverride =
  | 'DEFAULT'
  | 'WARN_ONLY'
  | 'LOCK_UNTIL_RELEASE'
  | 'ELIMINATE_AND_BRIDGE'
  | 'ELIMINATE_IMMEDIATELY'
  | 'NON_TAG_ONLY';

export interface GeoZoneDoc {
  id: string;
  name: string;
  shortCode: string;
  type: GeoZoneType;
  polygon: GeoPoint[];
  bbox: GeoBbox;
  linkedSectorId: string | null;
  active: boolean;
  enforcementOverride: GeoZoneEnforcementOverride;
  yellowBufferEnabled?: boolean;
  yellowBufferMeters?: number | null;
  yellowTimerSeconds?: number | null;
  isDemo?: boolean;
  updatedAtMs: number;
  updatedBy: string;
}

export type TrackingPreset = 'SPARK_SAVER_60S' | 'BALANCED_20S' | 'FINALE_8S';
export type SafeZonePolicy = 'ELIMINATE_IMMEDIATELY' | 'LOCK_UNTIL_RELEASE' | 'NON_TAG_ONLY';
export type DualFinalistViolationMode = 'ADMIN_REVIEW' | 'TIEBREAKER';
export type RedZoneEnforcementMode = 'LOCK_UNTIL_RELEASE' | 'ELIMINATE_AND_BRIDGE';
export type RestrictionReleaseMode = 'MARSHAL_OR_ADMIN_APPROVAL' | 'AUTO_ON_SAFE_RETURN';
export type HunterVisibilityMode =
  | 'WAVE_ONLY_LIVE'
  | 'ALWAYS_LIVE_TARGET'
  | 'SECTOR_PING_ONLY';
export type RevealIdentityMode = 'ANONYMOUS_BLIPS' | 'TARGET_HIGHLIGHTED' | 'NAMED_BLIPS';
export type GpsFixStatus = 'OK' | 'LOW_ACCURACY' | 'PERMISSION_DENIED' | 'STALE';

export type LivenessGpsHealth =
  | 'OK'
  | 'PERMISSION_DENIED'
  | 'POSITION_UNAVAILABLE'
  | 'GPS_DISABLED';

export type LivenessClientEvent =
  | 'PING_OK'
  | 'GPS_ERROR'
  | 'HEARTBEAT'
  | 'PAGE_HIDDEN'
  | 'PAGE_CLOSED'
  | 'RECOVERED';

export type LivenessEnforcementMode = 'AUTO_ELIMINATE' | 'PREVIEW_CONFIRM';

export type LivenessStateMirror =
  | 'ONLINE_ACTIVE'
  | 'GPS_OFF'
  | 'OFFLINE'
  | 'APP_CLOSED'
  | 'EXEMPT';

export type LivenessDisplayStatus =
  | 'ONLINE_ACTIVE'
  | 'GPS_OFF_COUNTDOWN'
  | 'OFFLINE_COUNTDOWN'
  | 'APP_CLOSED_COUNTDOWN'
  | 'LIVENESS_EXEMPT'
  | 'ELIMINATED_TIMEOUT';

export type LivenessExemptReason =
  | 'PHONE_SWAP'
  | 'DEAD_BATTERY'
  | 'CELLULAR_DEAD_ZONE'
  | 'MARSHAL_DESK'
  | 'OTHER';

export type LivenessTimeoutReason =
  | 'GPS_OFF_TIMEOUT'
  | 'OFFLINE_TIMEOUT'
  | 'APP_CLOSED_TIMEOUT';

export interface PlayerPrivateLivenessView {
  state: 'ONLINE_ACTIVE' | 'GPS_OFF' | 'APP_CLOSED' | 'EXEMPT';
  gpsOffExpiresAtMs: number | null;
  lastServerSeenAtMs: number;
  exemptUntilMs: number | null;
  recoveryMessage: string | null;
}

export interface CampusCenterConfig {
  lat: number;
  lng: number;
  defaultZoom: number;
  isCalibrated: boolean;
}

export interface GpsSettingsDoc {
  gpsEnabled: boolean;
  trackingPreset: TrackingPreset;
  campusCenter: CampusCenterConfig;
  maxAllowedAccuracyMeters: number;
  redZoneEdgeBufferMeters: number;
  redZoneConsecutiveHitsRequired: number;
  redZoneGraceSeconds: number;
  redZoneEnforcementMode: RedZoneEnforcementMode;
  restrictionReleaseMode: RestrictionReleaseMode;
  safeZonePolicy?: SafeZonePolicy;
  safeZoneMaxAccuracyMeters?: number;
  safeZoneEdgeBufferMeters?: number;
  safeZoneLiveHitsRequired?: number;
  safeZoneRevealHitsRequired?: number;
  dualFinalistViolationMode?: DualFinalistViolationMode;
  yellowZonesEnabled?: boolean;
  defaultYellowBufferMeters?: number;
  boundaryYellowBufferMeters?: number;
  yellowTimerSeconds?: number;
  yellowGraceSeconds?: number;
  yellowMaxAccuracyMeters?: number;
  yellowExitHysteresisMeters?: number;
  yellowTimerPolicy?: YellowTimerPolicy;
  yellowReentryCooldownSeconds?: number;
  hunterVisibilityMode: HunterVisibilityMode;
  ffaWaveRadarMode?: FfaWaveRadarMode;
  targetFuzzMeters: number;
  waveRadarRefreshSeconds?: number;
  waveDurationSeconds?: number;
  waveIntervalMinutes?: number;
  waveEndLastPinGraceSeconds?: number;
  waveAlsoShowsAnonymousCrowd?: boolean;
  autoRevealAfterWave: boolean;
  revealDurationSeconds: number;
  revealIdentityMode: RevealIdentityMode;
  maxSnapshotAgeSeconds: number;
  marshalCanViewAllGps: boolean;
  teleportSpeedThresholdMps: number;
  livenessWatchdogEnabled?: boolean;
  livenessEnforcementMode?: LivenessEnforcementMode;
  gpsOffTimeoutSeconds?: number;
  offlineTimeoutSeconds?: number;
  appClosedTimeoutSeconds?: number;
  staleWarningAfterSeconds?: number;
  livenessGraceSeconds?: number;
  livenessReentryCooldownSeconds?: number;
  roundResumeGraceSeconds?: number;
  updatedAtMs: number;
}

export interface GpsPublicConfig {
  gpsEnabled: boolean;
  trackingPreset: TrackingPreset;
  uploadIntervalSec: number;
  minMoveMeters: number;
  campusCenter: CampusCenterConfig;
  hunterVisibilityMode: HunterVisibilityMode;
  ffaWaveRadarMode?: FfaWaveRadarMode;
  targetFuzzMeters: number;
  waveRadarRefreshSeconds?: number;
  waveAlsoShowsAnonymousCrowd?: boolean;
  waveEndLastPinGraceSeconds?: number;
  safeZonePolicy?: SafeZonePolicy;
  yellowZonesEnabled?: boolean;
  defaultYellowBufferMeters?: number;
  boundaryYellowBufferMeters?: number;
  yellowTimerSeconds?: number;
  livenessWatchdogEnabled?: boolean;
  gpsOffTimeoutSeconds?: number;
  offlineTimeoutSeconds?: number;
  appClosedTimeoutSeconds?: number;
  staleWarningAfterSeconds?: number;
}

export interface ActiveRevealSummary {
  revealId: string;
  startsAtMs: number;
  expiresAtMs: number;
  durationSeconds: number;
  restrictedCount: number;
  redZoneEliminatedCount?: number;
  safeZoneEliminatedCount?: number;
  yellowZoneTimeoutCount?: number;
  identityMode: RevealIdentityMode;
  triggeredBy: 'WAVE_CLOSE' | 'ADMIN_MANUAL';
  waveNumber?: number | null;
}

export interface RevealSnapshotPoint {
  playerId: string; // Stripped before sending to /play or /display
  publicCode?: string; // Included only if NAMED_BLIPS
  lat: number;
  lng: number;
  accuracyMeters: number;
  isRestricted: boolean;
  isFresh: boolean;
  ephemId: string;
}

export interface RevealSnapshotDoc {
  revealId: string;
  triggeredBy: 'WAVE_CLOSE' | 'ADMIN_MANUAL';
  waveNumber?: number | null;
  startsAtMs: number;
  expiresAtMs: number;
  durationSeconds: number;
  identityMode: RevealIdentityMode;
  restrictedCount: number;
  safeZoneEliminatedCount?: number;
  staleExcludedCount: number;
  totalIncludedCount: number;
  points: RevealSnapshotPoint[];
}

export interface PlayerLocationDoc {
  playerId: string;
  lat: number;
  lng: number;
  accuracyMeters: number;
  headingDeg?: number | null;
  speedMps?: number | null;
  clientTimestampMs: number;
  serverUpdatedAtMs: number;
  insideZoneIds: string[];
  insideSafeZoneIds: string[];
  consecutiveRedZoneHits: number;
  firstEnteredRedZoneAtMs: number | null;
  consecutiveSafeHits: number;
  lastAccuracyAccepted: boolean;
  lastDistanceJumpMeters: number;
  lastSpeedMps: number;
  gpsStatus: GpsFixStatus;
  replayTrail?: EncodedTrailPoint[];
  lastReplaySampleAtMs?: number | null;
  lastSeenAtMs?: number;
  gpsHealth?: LivenessGpsHealth;
  lastClientEvent?: LivenessClientEvent;
  pageHiddenAtMs?: number | null;
  gpsOffStartedAtMs?: number | null;
  gpsOffExpiresAtMs?: number | null;
  offlineTimerFrozenRemainingMs?: number | null;
  gpsOffTimerFrozenRemainingMs?: number | null;
  lastLivenessRecoveredAtMs?: number | null;
  lastLivenessRemainingMs?: number | null;
  livenessFlapCount?: number;
  isDemo: boolean;
}

export interface PlayerRestrictionInfo {
  zoneId: string;
  zoneName: string;
  triggeredAtMs: number;
  triggerSource: 'LIVE_PING' | 'WAVE_REVEAL' | 'ADMIN_MANUAL';
  accuracyMeters: number;
  nearestSafeBearingDeg?: number | null;
  nearestSafeDistanceMeters?: number | null;
  appealNote?: string | null;
  appealStatus?: 'NONE' | 'PENDING' | 'DENIED';
}

export interface SectorDoc {
  id: string;
  name: string;
  shortCode: string;
  order: number;
  isCentralHub: boolean;
  status: SectorStatus;
  description: string;
  mapGrid: {
    x: number; // 0..1000 SVG coordinate space
    y: number; // 0..600 SVG coordinate space
    w: number;
    h: number;
  };
  lastEliminationAtMs?: number | null;
}

/**
 * Server-only player document (`players_admin/{playerId}`).
 * Zero direct client access.
 */
export interface PlayerAdminDoc {
  playerId: string;
  badgeNumber: number;
  publicCode?: string; // Permanent front-of-badge ID e.g. BLK-042
  badgeVersion?: number;
  revokedTokenHashes?: string[]; // SHA-256 hashes of replaced QR/backup tokens
  badgeUnreadableNeedsReprint?: boolean;
  uid: string | null;
  activeSessionHash?: string | null; // SHA-256 of httpOnly device session token
  sessionIssuedAtMs?: number | null;
  deviceResetCount?: number;
  lastIpHash?: string | null; // Salted SHA-256 IP hash (soft collusion hint only)
  ineligibleForTopHunter?: boolean;
  eligibilityNote?: string | null;
  consecutiveMissedWaves?: number;
  waveExemptUntilWaveNumber?: number | null;
  autoDqPending?: boolean;
  codeLockoutCount?: number;
  dismissedDisputeCount?: number;
  displayName: string;
  rollOrRegNo: string;
  branch: string;
  year: string;
  joinCode: string; // 6-char uppercase alphanumeric claim code
  status: PlayerStatus;
  rulesAcceptedAtMs: number | null;
  qrToken: string; // 128-bit hex secret printed on back-mounted A5 QR placard
  backupCode: string; // 4-digit zero-padded plaintext (admin print only)
  backupCodeHash: string; // SHA-256 salted hash
  targetId: string | null;
  hunterId: string | null;
  tagsCount: number;
  lastTagAtMs: number | null;
  lastSectorId: string | null;
  lastCheckInWaveNumber: number;
  isPingExposed: boolean;
  exposedAtMs: number | null;
  checkedInAtMs: number | null;
  eliminatedAtMs: number | null;
  eliminatedById: string | null;
  eliminatedByName: string | null;
  eliminationMethod: EliminationMethod | null;
  eliminationSectorId: string | null;
  eliminationWaveNumber: number | null;
  eliminationEventId: string | null;
  failedCodeAttempts: number;
  failedCodeWindowStartMs: number;
  codeLockoutUntilMs: number | null;
  badgeStrikes?: number;
  activeWarning?: ComplianceWarning | null;
  complianceHistory?: ComplianceHistoryEntry[];
  lastComplianceReportAtMs?: number | null;
  totalComplianceReportsFiled?: number;
  complianceReportCooldownUntilMs?: number | null;
  isRestricted?: boolean;
  restriction?: PlayerRestrictionInfo | null;
  restrictionCount?: number;
  consecutiveSafeZoneViolationHits?: number;
  safeZoneExemptUntilMs?: number | null;
  safeZoneExemptReason?: string | null;
  safeZoneExemptGrantedBy?: string | null;
  yellowZoneState?: YellowZoneState | null;
  lastExitedYellowAtMs?: number | null;
  lastYellowRemainingMs?: number | null;
  yellowWarningsCount?: number;
  yellowCumulativeMsUsed?: number;
  eliminationZoneId?: string | null;
  eliminationZoneName?: string | null;
  eliminationAccuracyMeters?: number | null;
  gpsConsentAcceptedAtMs?: number | null;
  gpsPermissionState?: 'UNKNOWN' | 'GRANTED' | 'DENIED';
  passToken?: string | null;
  passTokenHash?: string | null;
  passVersion?: number;
  revokedPassTokenHashes?: string[];
  refreshmentRedemption?: PassRedemptionSlot | null;
  jammingRedemption?: PassRedemptionSlot | null;
  passDuplicateAttemptsCount?: number;
  pendingRoundTargetId?: string | null;
  pendingRoundHunterId?: string | null;
  livenessState?: LivenessStateMirror;
  gpsOffExpiresAtMs?: number | null;
  livenessExemptUntilMs?: number | null;
  livenessExemptReason?: LivenessExemptReason | null;
  livenessExemptGrantedBy?: string | null;
  pendingLivenessReview?: boolean;
  pendingLivenessReason?: LivenessTimeoutReason | null;
  // Telemetry accumulators for Micro-Awards & 9:16 Dossier Story Card
  totalDistanceMeters?: number;
  lastAcceptedGeoPoint?: { lat: number; lng: number; atMs: number } | null;
  gpsSpoofFlagged?: boolean;
  wavesSurvivedCount?: number;
  closestHunterApproach?: {
    meters: number;
    waveNumber: number;
    hunterId: string;
    sectorName: string | null;
    atMs: number;
  } | null;
  closestApproachAsHunter?: {
    meters: number;
    waveNumber: number;
    atMs: number;
  } | null;
  ghostWaveStreak?: number;
  maxGhostWaveStreak?: number;
  ghostTotalWaves?: number;
  minHunterDistanceOverallMeters?: number | null;
  fastestWaveTagSeconds?: number | null;
  fastestWaveTagNumber?: number | null;
  excludeFromMicroAwards?: boolean;
  microAwards?: AwardId[];
  isDemo: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface TargetPingInfo {
  sectorId: string | null;
  sectorName: string;
  pingedAtMs: number;
  reason: 'MISSED_WAVE';
}

export interface PlayerTargetView {
  displayName: string;
  publicCode?: string;
  branch: string;
  year: string;
  avatarInitials: string;
  badgeNumber: number;
  lastKnownPing: TargetPingInfo | null;
  sealed?: boolean;
  sealedLabel?: string;
}

export interface PlayerLineageEntry {
  hunterName: string | null;
  targetName: string | null;
}

export interface PlayerRecapView {
  survivalMinutes: number;
  eliminatedAtMs: number | null;
  eliminatedByName: string | null;
  eliminatedByRevealed: boolean;
  eliminationSectorName: string | null;
  eliminationWaveNumber: number | null;
  eliminationReason?: EliminationMethod | null;
  eliminationZoneName?: string | null;
  eliminationAccuracyMeters?: number | null;
  finalRank: number | null;
  lineage: PlayerLineageEntry | null; // Populated ONLY when ENDED && postGameRevealUnlocked
}

/**
 * Private player document (`players_private/{uid}`).
 * Readable ONLY when `request.auth.uid == uid`.
 * INVARIANT: Never contains `hunterId`, `qrToken`, `backupCode`, or other player IDs.
 */
export interface PlayerPrivateDoc {
  playerId: string;
  badgeNumber: number;
  publicCode?: string;
  displayName: string;
  branch: string;
  year: string;
  status: PlayerStatus;
  rulesAccepted: boolean;
  tagsCount: number;
  target: PlayerTargetView | null;
  currentSectorId: string | null;
  currentSectorName: string | null;
  lastCheckInWaveNumber: number;
  isSelfPingExposed: boolean;
  checkedInAtMs: number | null;
  recap: PlayerRecapView | null;
  activeDisputeId: string | null;
  codeLockoutUntilMs: number | null;
  badgeStrikes?: number;
  activeWarning?: PlayerPrivateWarning | null;
  canReportTarget?: boolean;
  complianceReportCooldownUntilMs?: number | null;
  hasOpenComplianceReport?: boolean;
  isRestricted?: boolean;
  restriction?: PlayerRestrictionInfo | null;
  yellowZoneState?: YellowZoneState | null;
  restrictionCount?: number;
  safeZoneExemptUntilMs?: number | null;
  safeZoneExemptReason?: string | null;
  targetEliminatedNotice?: string | null;
  gpsConsentAccepted?: boolean;
  hunterViewTargetHold?: boolean;
  liveness?: PlayerPrivateLivenessView | null;
  pass?: PlayerPrivatePassView | null;
  myRecentPhotoTags?: PlayerRecentPhotoTagView[];
  eliminationPhotoTagSummary?: {
    eliminatedByPublicCode: string | null;
    eliminatedByName: string | null;
    serverReceivedAtMs: number;
    zoneName: string | null;
  } | null;
  updatedAtMs: number;
}

/**
 * Public sanitized event feed (`public_events/{eventId}`).
 * Raw hunter/target names are NEVER stored here when anonymized.
 */
export interface PublicEventDoc {
  id: string;
  type: PublicEventType;
  message: string;
  sectorId?: string | null;
  sectorName?: string | null;
  waveNumber?: number | null;
  attributionState: AttributionMode;
  revealEligible?: boolean;
  timestampMs: number;
}

export interface CheckpointDoc {
  checkpointId: string;
  label: string;
  sectorId: string;
  sectorName: string;
  qrToken: string; // Printed on outdoor A4 poster (`BLK:CHK:{token}`)
  rotatingCode: string; // Optional 4-char anti-photo pin for active wave
  active: boolean;
  createdAtMs: number;
}

export interface WaveCheckpointSnapshot {
  checkpointId: string;
  label: string;
  sectorId: string;
  sectorName: string;
  rotatingCode: string;
}

export interface WaveDoc {
  waveId: string;
  waveNumber: number;
  announcedAtMs?: number;
  startedAtMs: number;
  endsAtMs: number;
  closedAtMs: number | null;
  status: 'ACTIVE' | 'CLOSED';
  instructions: string;
  requireRotatingCode: boolean;
  verificationMode?: CheckpointVerificationMode;
  pinRotationSeconds?: number;
  requiresCheckpointScan?: boolean;
  isRapidPulse?: boolean;
  requiredCheckpointsCount: number;
  checkedInPlayerIds: string[];
  exposedPlayerIds: string[];
  exposedCount: number;
  totalActiveAtStart: number;
  checkpoints: WaveCheckpointSnapshot[];
}

export interface DisputeDoc {
  disputeId: string;
  eliminationEventId: string;
  reporterPlayerId: string;
  reporterName: string;
  hunterPlayerId: string;
  hunterName: string;
  inheritedTargetId: string | null;
  sectorName: string | null;
  reason: DisputeReason;
  note: string;
  status: DisputeStatus;
  resolvedBy: string | null;
  resolutionNote: string | null;
  createdAtMs: number;
  resolvedAtMs: number | null;
}

export interface AuditLogDoc {
  logId: string;
  action: string;
  actorRole: 'PLAYER' | 'MARSHAL' | 'ADMIN' | 'CASTER' | 'REVIEWER' | 'DESK' | 'SYSTEM';
  actorId: string;
  actorLabel: string;
  subjectPlayerId?: string | null;
  targetPlayerId?: string | null;
  publicEventId?: string | null;
  metadata: Record<string, unknown>;
  timestampMs: number;
}

/** Admin badge export payload (returned strictly to authenticated Admins). */
export interface PrintableBadgeRecord {
  playerId: string;
  badgeNumber: number;
  publicCode?: string;
  badgeVersion?: number;
  displayName: string;
  rollOrRegNo: string;
  branch: string;
  year: string;
  joinCode: string;
  qrToken: string;
  backupCode: string;
  claimQrPayload: string;
  tagQrPayload: string;
  isDemo: boolean;
}




export interface AdminLoopNode {
  playerId: string;
  badgeNumber: number;
  displayName: string;
  branch: string;
  year: string;
  status: PlayerStatus;
  targetId: string | null;
  hunterId: string | null;
  tagsCount: number;
  isPingExposed: boolean;
  lastSectorId: string | null;
  lastCheckInWaveNumber: number;
  isDemo: boolean;
}




export interface AdminPlayerRow {
  playerId: string;
  badgeNumber: number;
  publicCode?: string;
  badgeVersion?: number;
  badgeUnreadableNeedsReprint?: boolean;
  deviceResetCount?: number;
  ineligibleForTopHunter?: boolean;
  eligibilityNote?: string | null;
  consecutiveMissedWaves?: number;
  waveExemptUntilWaveNumber?: number | null;
  autoDqPending?: boolean;
  displayName: string;
  rollOrRegNo: string;
  branch: string;
  year: string;
  joinCode: string;
  status: PlayerStatus;
  claimed: boolean;
  rulesAccepted: boolean;
  tagsCount: number;
  isPingExposed: boolean;
  lastSectorId: string | null;
  lastCheckInWaveNumber: number;
  eliminatedAtMs: number | null;
  eliminatedByName: string | null;
  eliminationMethod: EliminationMethod | null;
  codeLockoutUntilMs: number | null;
  badgeStrikes?: number;
  hasActiveWarning?: boolean;
  activeWarningAcked?: boolean | null;
  livenessState?: LivenessStateMirror;
  gpsOffExpiresAtMs?: number | null;
  livenessExemptUntilMs?: number | null;
  livenessExemptReason?: LivenessExemptReason | null;
  pendingLivenessReview?: boolean;
  pendingLivenessReason?: LivenessTimeoutReason | null;
  isDemo: boolean;
}

// ==============================================================================
// 9:16 CLASSIFIED DOSSIER STORY CARD & AUTOMATED MICRO-AWARDS TYPES
// ==============================================================================

export type AwardId =
  | 'CHAMPION'
  | 'TOP_HUNTER'
  | 'CLOSEST_CALL'
  | 'THE_GHOST'
  | 'MARATHONER'
  | 'APEX_STRIKE';

export type DossierTheme = 'OBSIDIAN' | 'ARCHIVE_BW' | 'TUNGSTEN';

export interface AwardRecord {
  awardId: AwardId;
  title: string;
  subtitle: string;
  accentHex: string;
  winnerPlayerId: string | null;
  winnerPublicCode: string | null;
  winnerDisplayName: string | null;
  winnerBranchYear: string | null;
  metricValueFormatted: string;
  metricContext: string | null;
  isManualOverride: boolean;
  overrideReason?: string;
  runnerUpSummary?: {
    publicCode: string;
    displayName: string;
    metricValueFormatted: string;
  } | null;
}

export interface AwardsSummaryDoc {
  computedAtMs: number;
  isFinalized: boolean;
  totalParticipants: number;
  awards: Record<AwardId, AwardRecord>;
}

export interface PlayerDossierPayload {
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  status: 'CHAMPION' | 'ELIMINATED' | 'DISQUALIFIED' | 'SURVIVOR';
  primaryBadge: {
    id: string;
    label: string;
    accentHex: string;
  };
  earnedAwards: Array<{ id: AwardId; label: string }>;
  finalRank: number | null;
  totalPlayers: number;
  survivalDurationFormatted: string;
  tagsCount: number;
  distanceKmFormatted: string;
  wavesSurvived: number;
  closestCallMetersFormatted: string | null;
  fastestWaveStrikeSecondsFormatted: string | null;
  eliminatedByLabel: string | null;
  storyHandleText: string;
  storyEventLabel: string;
}

export interface CeremonySlide {
  awardId: AwardId;
  title: string;
  subtitle: string;
  accentHex: string;
  winnerPublicCode: string | null;
  winnerDisplayName: string | null;
  winnerBranchYear: string | null;
  metricValueFormatted: string;
  metricContext: string | null;
}

// ==============================================================================
// 60-SECOND CINEMATIC TIME-LAPSE REPLAY TYPES
// ==============================================================================

/** [offsetSecSinceGameStart, latE5, lngE5, flagsBitmask] */
export type EncodedTrailPoint = [number, number, number, number];

export type ReplayPrivacyMode = 'FULL_NAMES' | 'CALLSIGN_ONLY' | 'ANONYMOUS';
export type ReplaySpeedMode = 'CINEMATIC_60S' | 'LINEAR_60S';
export type ReplayCameraMode = 'AUTO_DIRECTOR' | 'LOCKED_CAMPUS';
export type ReplayEventType =
  | 'TAG'
  | 'SAFE_ZONE_OUT'
  | 'RED_ZONE_LOCK'
  | 'RED_ZONE_OUT'
  | 'DQ'
  | 'WAVE_START'
  | 'WAVE_END'
  | 'FINALE_1V1'
  | 'GAME_OVER';

export interface ReplayEvent {
  offsetSec: number;
  type: ReplayEventType;
  latE5?: number;
  lngE5?: number;
  primaryCode?: string;
  secondaryCode?: string;
  primaryName?: string;
  secondaryName?: string;
  sectorName?: string;
  waveNumber?: number;
}

export interface ReplayPlayerSummary {
  ephemId: string;
  publicCode?: string;
  displayName?: string;
  branch?: string;
  year?: string;
  finalStatus: PlayerStatus;
  tagsCount: number;
  eliminatedAtSec?: number;
  distanceKm: number;
  earnedBadge?: string;
}

export interface ReplayZoneSnapshot {
  id: string;
  name: string;
  shortCode: string;
  type: GeoZoneType;
  effectiveEnforcement: 'ELIMINATE_IMMEDIATELY' | 'LOCK_UNTIL_RELEASE' | 'NON_TAG_ONLY' | 'RED_ZONE' | 'PLAY_BOUNDARY';
  polygon: GeoPoint[];
}

export interface ReplayWaveSnapshot {
  waveNumber: number;
  startOffsetSec: number;
  endOffsetSec: number;
  requiresCheckpointScan: boolean;
}

export interface ReplayPhaseMark {
  phase: GamePhase;
  offsetSec: number;
}

export interface ReplayTrack {
  ephemId: string;
  points: EncodedTrailPoint[];
}

export interface ReplayChunkDoc {
  chunkIndex: number;
  tracks: ReplayTrack[];
}

export interface ReplayMetaDoc {
  compiledAtMs: number;
  gameTitle: string;
  eventLabel: string;
  gameStartMs: number;
  gameEndMs: number;
  realDurationSec: number;
  targetPlaybackSec: number;
  campusCenter: GeoPoint;
  bounds: GeoBbox;
  chunkCount: number;
  zones: ReplayZoneSnapshot[];
  waves: ReplayWaveSnapshot[];
  phaseMarks: ReplayPhaseMark[];
  events: ReplayEvent[];
  playersSummary: ReplayPlayerSummary[];
  winners: {
    champion?: { ephemId: string; publicCode?: string; displayName?: string; tagsCount: number };
    topHunter?: { ephemId: string; publicCode?: string; displayName?: string; tagsCount: number };
  };
  totalPlayers: number;
  totalValidPoints: number;
  totalEliminations: number;
  totalWaves: number;
  replayPrivacyMode: ReplayPrivacyMode;
  replayPublished: boolean;
  isDemo?: boolean;
}

export interface ReplayFullPayload {
  meta: ReplayMetaDoc;
  tracks: ReplayTrack[];
}

// ==============================================================================
// SPOILER-SAFE MC / CASTER VIEW (`/admin/cast`) & PA SOUNDBOARD TYPES
// ==============================================================================

export interface CasterConfig {
  allowDarkPhaseProximityCues: boolean;
  minPlayersInSectorForCallout: number;
  castAllowNamedStreaks: boolean;
  castCueCooldownSeconds: number;
  castRefreshIntervalSec: number;
  casterCanTriggerDisplayBanners: boolean;
  casterCanTriggerWaves: boolean;
  casterHinglishFlavor: boolean;
}

// ==============================================================================
// DIGITAL-ONLY `MY PASS` QR, `INTERMISSION` SAFE-HOUSE & ROUND 2 RESHUFFLE TYPES
// ==============================================================================

export type PauseMode = 'EMERGENCY_PAUSE' | 'INTERMISSION';
export type PassRedemptionMode = 'SEPARATE_BENEFITS' | 'COMBINED_SINGLE_SCAN';
export type PassBenefit = 'REFRESHMENT' | 'JAMMING' | 'COMBINED';
export type PassActorRole = 'ADMIN' | 'MARSHAL' | 'DESK';
export type PassScanResult =
  | 'REDEEMED'
  | 'DUPLICATE_BLOCKED'
  | 'REVOKED_BLOCKED'
  | 'DISQUALIFIED_BLOCKED'
  | 'UNDONE_BY_ADMIN';

export interface PassRedemptionSlot {
  redeemed: boolean;
  redeemedAt: number | null;
  redeemedByActorId: string | null;
  redeemedByRole: PassActorRole | null;
  deskLabel: string | null;
  method: 'QR' | 'MANUAL' | 'ADMIN_OVERRIDE' | null;
  note?: string | null;
}

export interface PassConfig {
  passRedemptionMode: PassRedemptionMode;
  passRedemptionOpen: boolean;
  refreshmentOpen: boolean;
  jammingOpen: boolean;
  allowDisqualifiedPassAccess: boolean;
  passVenueLabel: string;
}

export interface PlayerPrivatePassView {
  qrPayload: string;
  passVersion: number;
  eligible: boolean;
  refreshmentRedeemedAt: number | null;
  jammingRedeemedAt: number | null;
  redemptionMode: PassRedemptionMode;
  passOpen: boolean;
  venueLabel: string;
}

export interface PassRedemptionDoc {
  id: string;
  playerId: string;
  publicCode: string;
  displayName: string;
  branch: string;
  year: string;
  playerStatusAtScan: PlayerStatus;
  benefit: PassBenefit;
  result: PassScanResult;
  method: 'QR' | 'MANUAL' | 'ADMIN_OVERRIDE';
  deskLabel: string | null;
  actorId: string;
  actorRole: PassActorRole;
  note: string | null;
  redeemedAtMs: number;
  isDemo: boolean;
}

export interface IntermissionState {
  active: boolean;
  title: string;
  venueLabel: string;
  actLabel: string;
  resumeAtMs: number | null;
  completedRoundNumber: number;
  nextRoundNumber: number;
  startedAtMs: number;
  stagedLoopReady: boolean;
  stagedSurvivorCount: number | null;
}

// ==============================================================================
// FREE-FOR-ALL (`FREE_FOR_ALL`), IN-APP PHOTO-TAG & 1-2s REVIEW DASHBOARD TYPES
// ==============================================================================

export type GameMode = 'FREE_FOR_ALL' | 'TARGET_LOOP';
export type EliminationMode = 'PHOTO_TAG' | 'QR_TAG';
export type FfaWaveRadarMode = 'ANONYMOUS_BLIPS' | 'OFF';

export type PhotoTagStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'SUPERSEDED'
  | 'REVERTED_BY_ADMIN'
  | 'DQ_ISSUED';

export type PhotoTagRejectReason =
  | 'BLURRY_OR_UNREADABLE'
  | 'NO_BIB_OR_FACE_PROOF'
  | 'OUT_OF_RANGE_OR_OBSTRUCTED'
  | 'INVALID_ZONE'
  | 'TARGET_EXEMPT'
  | 'CONTACT_VIOLATION'
  | 'STALE_OR_SCREEN_PHOTO'
  | 'SUPERSEDED_BY_EARLIER_CAPTURE'
  | 'SUPERSEDED_HUNTER_ELIMINATED'
  | 'DUPLICATE_SUBMISSION'
  | 'OTHER';

export type PhotoTagDqReason =
  | 'COVERED_BIB'
  | 'MASKED_FACE'
  | 'VANDALISM'
  | 'PRIVACY_VIOLATION'
  | 'CONTACT_VIOLATION'
  | 'SCREEN_PHOTO_CHEAT'
  | 'OTHER';

export type PhotoTagConflictFlag =
  | 'MUTUAL_CAPTURE_RACE'
  | 'MULTI_HUNTER_SAME_TARGET'
  | 'GPS_CLIENT_SERVER_MISMATCH'
  | 'HUNTER_IN_INVALID_ZONE'
  | 'TARGET_IN_SAFE_OR_EXEMPT'
  | 'DUPLICATE_PHOTO_HASH';

export type PhotoTagReviewerRole = 'ADMIN' | 'MARSHAL' | 'REVIEWER';

export interface PhotoTagConfig {
  maxPendingPerHunter: number;
  submitCooldownSeconds: number;
  conflictWindowSeconds: number;
  clientServerGpsMismatchMeters: number;
  reviewLeaseSeconds: number;
  autoSupersedeLaterPending: boolean;
  allowReviewerDirectDq: boolean;
  allowMarshalReview: boolean;
}

export interface PhotoTagDoc {
  id: string;
  hunterPlayerId: string;
  hunterPublicCode: string;
  hunterDisplayName: string;
  claimedTargetPlayerId: string | null;
  claimedTargetPublicCode: string | null;
  claimedTargetDisplayName: string | null;
  resolvedTargetPlayerId: string | null;
  resolvedTargetPublicCode: string | null;
  serverReceivedAtMs: number;
  clientCapturedAtMs: number;
  phaseAtCapture: GamePhase;
  roundNumber: number;
  waveNumberAtCapture: number | null;
  waveStartedAtMs: number | null;
  hunterGps: {
    lat: number | null;
    lng: number | null;
    accuracyMeters: number | null;
    source: 'CLIENT_CAPTURE' | 'SERVER_LAST_FIX' | 'NONE';
    serverFixDistanceMismatchMeters: number | null;
    zoneStatus: 'CLEAR' | 'YELLOW_BUFFER' | 'RED_ZONE' | 'SAFE_ZONE' | 'OUTSIDE_BOUNDARY' | 'UNKNOWN';
    zoneName: string | null;
  };
  targetLastKnownZone: {
    zoneStatus: string;
    zoneName: string | null;
    isExempt: boolean;
    isRestricted: boolean;
    distanceFromHunterMeters: number | null;
  } | null;
  imageMimeType: 'image/jpeg' | 'image/webp';
  imageByteSize: number;
  imageWidth: number;
  imageHeight: number;
  imageSha256Short: string;
  duplicateOfPhotoTagId: string | null;
  status: PhotoTagStatus;
  rejectReason: PhotoTagRejectReason | null;
  dqAction: {
    targetRole: 'TARGET' | 'HUNTER';
    reason: PhotoTagDqReason;
    issuedAtMs: number;
  } | null;
  conflictFlags: PhotoTagConflictFlag[];
  relatedConflictTagIds: string[];
  note: string;
  lease: {
    actorId: string;
    actorRole: PhotoTagReviewerRole;
    expiresAtMs: number;
  } | null;
  reviewedByActorId: string | null;
  reviewedByRole: string | null;
  reviewedAtMs: number | null;
  reviewNote: string | null;
  evidencePurgedAtMs: number | null;
  isDemo: boolean;
}

export interface PhotoTagEvidenceDoc {
  tagId: string;
  mimeType: 'image/jpeg' | 'image/webp';
  imageBase64: string;
  byteSize: number;
  width: number;
  height: number;
  sha256Hash: string;
  uploadedByPlayerId: string;
  uploadedAtMs: number;
  isDemo: boolean;
}

export interface PlayerRecentPhotoTagView {
  id: string;
  claimedPublicCode: string | null;
  status: PhotoTagStatus;
  rejectReasonLabel: string | null;
  serverReceivedAtMs: number;
  reviewedAtMs: number | null;
}

export type CasterCueCategory =
  | 'PROXIMITY'
  | 'WAVE'
  | 'ELIMINATION'
  | 'SECTOR'
  | 'STREAK'
  | 'ZONE_ALERT'
  | 'REMINDER'
  | 'FINALE'
  | 'CEREMONY';

export type CasterCueUrgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface CasterCueCard {
  id: string;
  dedupeKey: string;
  category: CasterCueCategory;
  urgency: CasterCueUrgency;
  headline: string;
  readAloudScript: string;
  displayBannerText?: string;
  sectorLabel?: string;
  expiresAtMs: number;
  createdAtMs: number;
  status: 'ACTIVE' | 'SPOKEN' | 'DISMISSED';
  safeToBroadcast: boolean;
}

export interface CastSectorHeatRow {
  sectorId: string;
  name: string;
  status: SectorStatus;
  countDisplay: string; // '< 2' when low-density!
  isHot: boolean;
}

export interface CastProximitySummary {
  suppressedReason: 'DARK_PHASE' | 'LOW_GPS_SAMPLE' | 'NONE';
  closestBand: '<15m' | '15-30m' | '30-60m' | null;
  activeHotPairsCount: number;
}

export interface CastFeedPayload {
  phase: GamePhase;
  serverNowMs: number;
  phaseEndsAtMs: number | null;
  nextWaveScheduledAtMs: number | null;
  activeWave: {
    waveNumber: number;
    status: 'ACTIVE' | 'CLOSED';
    startedAtMs?: number;
    endsAtMs: number;
    requiresCheckpointScan: boolean;
  } | null;
  aliveCount: number;
  totalCheckedIn: number;
  eliminationsLast5Min: number;
  activeRestrictedCount: number;
  offlineCount?: number;
  gpsOffCount?: number;
  topStreakTags: number;
  proximitySummary: CastProximitySummary;
  sectorHeat: CastSectorHeatRow[];
  cues: CasterCueCard[];
  spokenHistory: CasterCueCard[];
  ceremonySlides?: CeremonySlide[];
  recentSafeFeed: Array<{ id: string; message: string; timestampMs: number }>;
  casterHinglishFlavor: boolean;
  permissions: {
    canTriggerDisplayBanners: boolean;
    canTriggerWaves: boolean;
    isAdmin: boolean;
  };
}

export interface CastStateDoc {
  lastComputedAtMs: number;
  cachedFeed: CastFeedPayload;
  cooldowns: Record<string, number>; // dedupeKey -> expiresAtMs
  dismissedIds: string[];
  spokenHistory: CasterCueCard[];
  demoBurstUntilMs?: number | null;
}
