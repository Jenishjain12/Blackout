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
  | 'ADMIN_DQ';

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
  | 'DISPUTE_REVERT';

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
  uid: string | null;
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
  isDemo: boolean;
}
