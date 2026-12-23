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
  | 'ADMIN_FORFEIT_TAG';

export type AnnouncementLevel = 'INFO' | 'WARNING' | 'CRITICAL';

export type DisputeReason =
  | 'SAFE_ZONE'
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
  | 'WRISTBAND_REMOVED'
  | 'QR_COVERED_OR_HIDDEN'
  | 'REFUSED_SCAN'
  | 'BADGE_TAMPERED'
  | 'BLOCKING_OR_SHIELD'
  | 'EXTERNAL_COLLUSION'
  | 'UNAUTHORIZED_TRACKER'
  | 'OTHER';

export type AnomalyAlertType =
  | 'RAPID_TAG_BURST'
  | 'SECTOR_CLUSTER'
  | 'INSTANT_POST_UNLOCK_TAG'
  | 'SHARED_NETWORK_PATTERN'
  | 'EXCESSIVE_DEVICE_RESETS'
  | 'REVOKED_BADGE_SCAN_ATTEMPT'
  | 'REPEATED_CODE_LOCKOUTS'
  | 'REPEATED_DISPUTE_SPAM';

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
  startedAtMs: number;
  endsAtMs: number;
  instructions: string;
  requireRotatingCode: boolean;
  verificationMode?: CheckpointVerificationMode;
  pinRotationSeconds?: number;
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
  serverTimeMs: number;
  updatedAtMs: number;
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
  qrToken: string; // 128-bit hex secret inside foldable flap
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
  startedAtMs: number;
  endsAtMs: number;
  closedAtMs: number | null;
  status: 'ACTIVE' | 'CLOSED';
  instructions: string;
  requireRotatingCode: boolean;
  verificationMode?: CheckpointVerificationMode;
  pinRotationSeconds?: number;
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
  actorRole: 'PLAYER' | 'MARSHAL' | 'ADMIN' | 'SYSTEM';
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
  isDemo: boolean;
}
