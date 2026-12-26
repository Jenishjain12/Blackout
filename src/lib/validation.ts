import { z } from 'zod';

// All request schemas use `.strict()` to defeat mass-assignment attacks
// (blocks attackers from injecting targetId, isAdmin, tagsCount, or role).

export const joinCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{6}$/, 'Enter a valid 6-character claim code.');

export const claimBadgeSchema = z
  .object({
    joinCode: z.string().trim().min(4).max(128),
    displayHint: z.string().max(120).optional(),
  })
  .strict();

export const acceptRulesSchema = z
  .object({
    accepted: z.literal(true, {
      errorMap: () => ({ message: 'You must accept the safety rules to enter.' }),
    }),
  })
  .strict();

export const tagRequestSchema = z
  .object({
    method: z.enum(['QR', 'CODE']),
    tokenOrCode: z.string().trim().min(4).max(256),
    sectorId: z.string().trim().max(80).optional(),
    idempotencyKey: z.string().trim().max(100).optional(),
  })
  .strict();

export const checkpointRequestSchema = z
  .object({
    checkpointToken: z.string().trim().min(4).max(256),
    waveCode: z.string().trim().max(16).optional(),
  })
  .strict();

export const sectorCheckInSchema = z
  .object({
    sectorId: z.string().trim().min(1).max(80),
  })
  .strict();

export const disputeRequestSchema = z
  .object({
    reason: z.enum([
      'SAFE_ZONE',
      'SAFE_ZONE_GPS_DRIFT',
      'CONNECTION_OR_GPS_DROP',
      'PHOTO_TAG_APPEAL',
      'PHYSICAL_CONTACT',
      'ACCIDENTAL_SCAN',
      'OTHER',
    ]),
    note: z.string().trim().min(4, 'Add a brief note explaining the violation.').max(280),
  })
  .strict();

export const marshalAuthSchema = z
  .object({
    pin: z.string().trim().min(4).max(16),
    marshalId: z.string().trim().max(24).optional(),
  })
  .strict();

export const marshalCheckInSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    checkedIn: z.boolean(),
  })
  .strict();

export const marshalManualTagSchema = z
  .object({
    hunterPlayerId: z.string().trim().min(1).max(100),
    targetVerificationCode: z.string().trim().min(4).max(256),
    sectorId: z.string().trim().max(80).optional(),
    note: z.string().trim().max(240).optional(),
  })
  .strict();

export const marshalResetDeviceSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

export const marshalReissueBadgeSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    reason: z.enum(['LOST', 'DAMAGED', 'SUSPECTED_SWAP', 'UNREADABLE_REPRINT']).default('UNREADABLE_REPRINT'),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const marshalFlagUnreadableSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const playerImportEntrySchema = z
  .object({
    displayName: z.string().trim().min(2).max(80),
    branch: z.string().trim().min(1).max(32).default('CSE'),
    year: z.string().trim().min(1).max(16).default('1st'),
    rollOrRegNo: z.string().trim().max(40).optional().default(''),
  })
  .strict();

export const adminImportPlayersSchema = z
  .object({
    players: z.array(playerImportEntrySchema).min(1).max(500),
    autoCheckIn: z.boolean().optional().default(false),
  })
  .strict();

export const adminLateJoinSchema = z
  .object({
    displayName: z.string().trim().min(2).max(80),
    branch: z.string().trim().min(1).max(32).default('CSE'),
    year: z.string().trim().min(1).max(16).default('1st'),
    rollOrRegNo: z.string().trim().max(40).optional().default(''),
    spliceIntoLoop: z.boolean().optional().default(true),
  })
  .strict();

export const adminPhaseSchema = z
  .object({
    action: z.enum([
      'HEAD_START',
      'OPEN_HUNT',
      'SHRINKING_ZONE',
      'FINALE_1V1',
      'PAUSE',
      'RESUME',
      'END',
      'UPDATE_TIMER',
      'RESET_TO_LOBBY',
    ]),
    durationMinutes: z.number().min(0).max(600).optional(),
    endTimestampMs: z.number().optional().nullable(),
  })
  .strict();

export const adminBuildLoopSchema = z
  .object({
    headStartMinutes: z.number().min(0).max(120).optional().default(10),
    includeRegistered: z.boolean().optional().default(false),
  })
  .strict();

export const adminTriggerWaveSchema = z
  .object({
    durationMinutes: z.number().min(0.5).max(60).optional(),
    durationSeconds: z.number().int().min(15).max(3600).optional(),
    requiresCheckpointScan: z.boolean().optional().default(true),
    instructions: z.string().trim().max(240).optional(),
    requireRotatingCode: z.boolean().optional().default(false),
    verificationMode: z.enum(['PIN_REQUIRED', 'STATIC_QR_ONLY']).optional(),
    pinRotationSeconds: z.number().int().min(0).max(900).optional(),
    isRapidPulse: z.boolean().optional().default(false),
    nextWaveIntervalMinutes: z.number().int().min(0).max(120).optional(),
    preRollSeconds: z.number().int().min(0).max(10).optional().default(3),
  })
  .strict();

export const adminSectorUpdateSchema = z
  .object({
    sectors: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(80),
            name: z.string().trim().min(2).max(80),
            shortCode: z.string().trim().min(1).max(8),
            order: z.number().int().min(0).max(99),
            isCentralHub: z.boolean().default(false),
            status: z.enum(['ACTIVE', 'CLOSING_SOON', 'LOCKED']),
            description: z.string().trim().max(200).default(''),
            mapGrid: z
              .object({
                x: z.number().min(0).max(1000),
                y: z.number().min(0).max(600),
                w: z.number().min(20).max(1000),
                h: z.number().min(20).max(600),
              })
              .strict(),
          })
          .strict()
      )
      .min(1)
      .max(30),
  })
  .strict();

export const adminAnnouncementSchema = z
  .object({
    text: z.string().trim().max(220),
    level: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('INFO'),
    clear: z.boolean().optional().default(false),
  })
  .strict();

export const adminDisputeResolveSchema = z
  .object({
    decision: z.enum(['UPHELD_REVERT', 'DISMISSED']),
    resolutionNote: z.string().trim().max(280).optional().default(''),
    forceOverride: z.boolean().optional().default(false),
  })
  .strict();

export const adminSettingsSchema = z
  .object({
    attributionMode: z.enum(['ANONYMIZED', 'FULL', 'DELAYED']).optional(),
    showLeaderboardNames: z.boolean().optional(),
    postGameRevealUnlocked: z.boolean().optional(),
    missedWaveActionMode: z.enum(['PREVIEW_CONFIRM', 'AUTO_DQ']).optional(),
    autoDqAfterMissedWaves: z.number().int().min(0).max(5).optional(),
    campusNatRelaxedIpLimits: z.boolean().optional(),
    finalConvergenceMinutes: z.number().int().min(5).max(60).optional(),
    pulseIntervalMinutes: z.number().int().min(2).max(15).optional(),
    safeZones: z.array(z.string().trim().min(2).max(140)).min(1).max(20).optional(),
    title: z.string().trim().min(2).max(80).optional(),
    subtitle: z.string().trim().min(2).max(80).optional(),
  })
  .strict();

export const adminDqSchema = z
  .object({
    reason: z.string().trim().max(200).optional().default('Rule violation'),
  })
  .strict();

export const adminDemoSimulateSchema = z
  .object({
    type: z
      .enum(['AUTO', 'TAG', 'WAVE_START', 'WAVE_CLOSE', 'SHRINK_SECTOR', 'BADGE_REPORT'])
      .optional()
      .default('AUTO'),
  })
  .strict();

// ==============================================================================
// BADGE COMPLIANCE, TAMPER REPORTING & STRIKE SCHEMAS
// ==============================================================================

export const complianceReasonSchema = z.enum([
  'BACK_QR_REMOVED',
  'BACK_QR_COVERED_OR_BAG',
  'WALL_PINNING_BLOCK',
  'REFUSED_SCAN',
  'BADGE_TAMPERED',
  'BLOCKING_OR_SHIELD',
  'EXTERNAL_COLLUSION',
  'UNAUTHORIZED_TRACKER',
  'OTHER',
  // Legacy compatibility
  'WRISTBAND_REMOVED',
  'QR_COVERED_OR_HIDDEN',
]);

export const complianceEvidenceSchema = z
  .object({
    mimeType: z.enum(['image/jpeg', 'image/webp']),
    base64: z
      .string()
      .min(64)
      .max(260_000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Invalid base64 image payload.'),
    width: z.number().int().min(64).max(1920),
    height: z.number().int().min(64).max(1920),
    captureSource: z.enum(['LIVE_CAMERA', 'FILE_UPLOAD', 'DEMO_SYNTHETIC']),
  })
  .strict();

export const adminComplianceSettingsSchema = z
  .object({
    complianceEvidenceEnabled: z.boolean().optional(),
    compliancePhotoRequiredForBackQr: z.boolean().optional(),
    complianceAllowFileUpload: z.boolean().optional(),
    marshalCanViewEvidencePhotos: z.boolean().optional(),
  })
  .strict();

/**
 * `.strict()` rejects spoofed fields like `targetId`, `isAdmin`, `tagsCount`.
 * Server ALWAYS resolves `accusedPlayerId = hunter.targetId`.
 */
export const reportBadgeSchema = z
  .object({
    reason: complianceReasonSchema,
    sectorId: z.string().trim().max(80).optional().nullable(),
    note: z.string().trim().max(280).optional().default(''),
    hasOfflineProof: z.boolean().optional().default(false),
    evidence: complianceEvidenceSchema.optional(),
  })
  .strict();

export const acknowledgeWarningSchema = z
  .object({
    warningId: z.string().trim().min(1).max(120),
    confirmed: z.literal(true, {
      errorMap: () => ({ message: 'Confirm that you have restored your badge visibly.' }),
    }),
  })
  .strict();

export const marshalComplianceFlagSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    reason: complianceReasonSchema,
    sectorId: z.string().trim().max(80).optional().nullable(),
    note: z.string().trim().max(280).optional().default(''),
    issueImmediateWarning: z.boolean().optional().default(false),
    adminMessage: z.string().trim().max(280).optional(),
    evidence: complianceEvidenceSchema.optional(),
  })
  .strict();

export const marshalComplianceWarnSchema = z
  .object({
    actionNote: z.string().trim().max(240).optional().default(''),
    adminMessage: z.string().trim().max(280).optional(),
  })
  .strict();

export const adminComplianceResolveSchema = z
  .object({
    action: z.enum(['WARN', 'DISMISS', 'DQ', 'FORFEIT_TAG']),
    adminMessage: z.string().trim().max(280).optional(),
    actionNote: z.string().trim().max(280).optional().default(''),
    broadcastReminder: z.boolean().optional().default(false),
    flagFalseReport: z.boolean().optional().default(false),
  })
  .strict();

export const adminDirectWarnSchema = z
  .object({
    reason: complianceReasonSchema.default('BACK_QR_REMOVED'),
    adminMessage: z.string().trim().max(280).optional(),
    actionNote: z.string().trim().max(240).optional().default(''),
    broadcastReminder: z.boolean().optional().default(false),
  })
  .strict();

export const adminReissueBadgeSchema = z
  .object({
    reason: z.enum(['LOST', 'DAMAGED', 'SUSPECTED_SWAP', 'UNREADABLE_REPRINT']).default('LOST'),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const adminAnomalyResolveSchema = z
  .object({
    action: z.enum(['MARK_BENIGN', 'EXCLUDE_TOP_HUNTER', 'CLEAR_EXCLUSION', 'ACTION_TAKEN']),
    playerId: z.string().trim().max(100).optional(),
    reviewNote: z.string().trim().max(240).optional().default(''),
  })
  .strict();

export const adminWaveExemptionSchema = z
  .object({
    playerId: z.string().trim().min(1).max(100),
    exemptUntilWaveNumber: z.number().int().min(0).max(50).nullable(),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const adminBulkDqPendingSchema = z
  .object({
    playerIds: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
    reason: z.string().trim().max(200).optional().default('Missed 2 consecutive Blackout Waves'),
  })
  .strict();

// ==============================================================================
// LIVE GPS RADAR, GLOBAL REVEAL & RED ZONE RESTRICTION SCHEMAS
// ==============================================================================

export const geoPointSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  })
  .strict();

export const playLocationSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    accuracyMeters: z.number().finite().min(0).max(10_000).optional(),
    headingDeg: z.number().finite().min(0).max(360).nullable().optional(),
    speedMps: z.number().finite().min(0).max(200).nullable().optional(),
    clientTimestamp: z.number().finite().positive().optional(),
    permissionState: z.enum(['GRANTED', 'DENIED', 'UNKNOWN']).optional(),
  })
  .strict();

export const gpsConsentSchema = z
  .object({
    accepted: z.literal(true, {
      errorMap: () => ({ message: 'Consent to live GPS tracking is required.' }),
    }),
  })
  .strict();

export const restrictionAppealSchema = z
  .object({
    note: z.string().trim().min(3, 'Add a brief message for the Marshal.').max(240),
  })
  .strict();

export const marshalReleasePlayerSchema = z
  .object({
    note: z.string().trim().max(240).optional().default(''),
  })
  .strict();

export const adminGeoZoneSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    shortCode: z.string().trim().min(1).max(10).optional().default('ZONE'),
    type: z.enum(['RED_ZONE', 'PLAY_BOUNDARY', 'SAFE_ZONE', 'YELLOW_ZONE']),
    polygon: z.array(geoPointSchema).min(3).max(100),
    linkedSectorId: z.string().trim().max(80).nullable().optional().default(null),
    active: z.boolean().optional().default(true),
    yellowBufferEnabled: z.boolean().optional(),
    yellowBufferMeters: z.number().min(0).max(30).nullable().optional(),
    yellowTimerSeconds: z.number().int().min(10).max(60).nullable().optional(),
    enforcementOverride: z
      .enum([
        'DEFAULT',
        'WARN_ONLY',
        'LOCK_UNTIL_RELEASE',
        'ELIMINATE_AND_BRIDGE',
        'ELIMINATE_IMMEDIATELY',
        'NON_TAG_ONLY',
      ])
      .optional()
      .default('DEFAULT'),
  })
  .strict();

export const adminGeoZonePatchSchema = adminGeoZoneSchema.partial().strict();

export const adminGpsSettingsSchema = z
  .object({
    gpsEnabled: z.boolean().optional(),
    trackingPreset: z.enum(['SPARK_SAVER_60S', 'BALANCED_20S', 'FINALE_8S']).optional(),
    campusCenter: z
      .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        defaultZoom: z.number().int().min(12).max(20).default(17),
        isCalibrated: z.boolean().default(true),
      })
      .strict()
      .optional(),
    maxAllowedAccuracyMeters: z.number().min(5).max(150).optional(),
    redZoneEdgeBufferMeters: z.number().min(0).max(50).optional(),
    redZoneConsecutiveHitsRequired: z.number().int().min(1).max(5).optional(),
    redZoneGraceSeconds: z.number().int().min(0).max(60).optional(),
    redZoneEnforcementMode: z.enum(['LOCK_UNTIL_RELEASE', 'ELIMINATE_AND_BRIDGE']).optional(),
    restrictionReleaseMode: z.enum(['MARSHAL_OR_ADMIN_APPROVAL', 'AUTO_ON_SAFE_RETURN']).optional(),
    safeZonePolicy: z.enum(['ELIMINATE_IMMEDIATELY', 'LOCK_UNTIL_RELEASE', 'NON_TAG_ONLY']).optional(),
    safeZoneMaxAccuracyMeters: z.number().min(5).max(100).optional(),
    safeZoneEdgeBufferMeters: z.number().min(0).max(15).optional(),
    safeZoneLiveHitsRequired: z.number().int().min(1).max(3).optional(),
    safeZoneRevealHitsRequired: z.number().int().min(1).max(3).optional(),
    dualFinalistViolationMode: z.enum(['ADMIN_REVIEW', 'TIEBREAKER']).optional(),
    yellowZonesEnabled: z.boolean().optional(),
    defaultYellowBufferMeters: z.number().min(5).max(30).optional(),
    boundaryYellowBufferMeters: z.number().min(5).max(25).optional(),
    yellowTimerSeconds: z.number().int().min(10).max(60).optional(),
    yellowGraceSeconds: z.number().int().min(0).max(8).optional(),
    yellowMaxAccuracyMeters: z.number().min(10).max(50).optional(),
    yellowExitHysteresisMeters: z.number().min(1).max(8).optional(),
    yellowTimerPolicy: z
      .enum(['RESUME_ON_QUICK_REENTRY', 'CUMULATIVE_MATCH_BANK', 'RESET_EACH_ENTRY'])
      .optional(),
    yellowReentryCooldownSeconds: z.number().int().min(0).max(60).optional(),
    hunterVisibilityMode: z
      .enum(['WAVE_ONLY_LIVE', 'ALWAYS_LIVE_TARGET', 'SECTOR_PING_ONLY'])
      .optional(),
    targetFuzzMeters: z.number().int().min(0).max(60).optional(),
    waveRadarRefreshSeconds: z.number().int().min(5).max(60).optional(),
    waveDurationSeconds: z.number().int().min(30).max(900).optional(),
    waveIntervalMinutes: z.number().int().min(0).max(120).optional(),
    waveEndLastPinGraceSeconds: z.number().int().min(0).max(10).optional(),
    waveAlsoShowsAnonymousCrowd: z.boolean().optional(),
    autoRevealAfterWave: z.boolean().optional(),
    revealDurationSeconds: z.number().int().min(5).max(20).optional(),
    revealIdentityMode: z.enum(['ANONYMOUS_BLIPS', 'TARGET_HIGHLIGHTED', 'NAMED_BLIPS']).optional(),
    maxSnapshotAgeSeconds: z.number().int().min(30).max(600).optional(),
    marshalCanViewAllGps: z.boolean().optional(),
    teleportSpeedThresholdMps: z.number().min(5).max(40).optional(),
    livenessWatchdogEnabled: z.boolean().optional(),
    livenessEnforcementMode: z.enum(['AUTO_ELIMINATE', 'PREVIEW_CONFIRM']).optional(),
    gpsOffTimeoutSeconds: z.number().int().min(60).max(900).optional(),
    offlineTimeoutSeconds: z.number().int().min(60).max(900).optional(),
    appClosedTimeoutSeconds: z.number().int().min(60).max(900).optional(),
    staleWarningAfterSeconds: z.number().int().min(30).max(300).optional(),
    livenessGraceSeconds: z.number().int().min(0).max(60).optional(),
    livenessReentryCooldownSeconds: z.number().int().min(0).max(180).optional(),
    roundResumeGraceSeconds: z.number().int().min(0).max(300).optional(),
  })
  .strict();

export const playHeartbeatSchema = z
  .object({
    event: z.enum([
      'HEARTBEAT',
      'GPS_DENIED',
      'GPS_UNAVAILABLE',
      'PAGE_HIDDEN',
      'PAGE_CLOSED',
      'APP_RESUME',
    ]),
    gpsPermissionState: z.enum(['GRANTED', 'DENIED', 'PROMPT']).optional(),
    clientTimestamp: z.number().finite().positive(),
  })
  .strict();

export const livenessExemptSchema = z
  .object({
    durationMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]),
    reason: z.enum([
      'PHONE_SWAP',
      'DEAD_BATTERY',
      'CELLULAR_DEAD_ZONE',
      'MARSHAL_DESK',
      'OTHER',
    ]),
    note: z.string().trim().max(200).optional().default(''),
  })
  .strict();

export const adminTriggerRevealSchema = z
  .object({
    durationSeconds: z.number().int().min(5).max(20).optional(),
  })
  .strict();

export const adminRestrictPlayerSchema = z
  .object({
    action: z.enum(['RESTRICT', 'RELEASE', 'ELIMINATE_AND_BRIDGE']),
    zoneName: z.string().trim().max(80).optional().default('Manual Admin Restriction'),
    reason: z.string().trim().max(240).optional().default(''),
  })
  .strict();

export const safeZoneExemptSchema = z
  .object({
    durationMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]),
    reason: z.enum(['WASHROOM', 'MEDICAL', 'MARSHAL_DESK', 'CLASS_EXIT', 'OTHER']),
    note: z.string().trim().max(200).optional().default(''),
  })
  .strict();

export const adminSafeZoneEliminateSchema = z
  .object({
    zoneId: z.string().trim().min(1).max(100),
    reason: z.string().trim().max(240).optional().default(''),
  })
  .strict();

export const adminRestorePlayerSchema = z
  .object({
    note: z.string().trim().max(240).optional().default(''),
    resolveDisputeId: z.string().trim().max(120).optional(),
  })
  .strict();

export const adminDemoSimulateExtendedSchema = z
  .object({
    type: z
      .enum([
        'AUTO',
        'TAG',
        'WAVE_START',
        'WAVE_CLOSE',
        'SHRINK_SECTOR',
        'BADGE_REPORT',
        'MOVE_PLAYERS',
        'REVEAL_SWEEP',
        'MANHUNT_WAVE_30S',
        'END_WAVE_DARK',
        'SAFE_ZONE_ELIMINATE',
        'STEP_YELLOW_ZONE',
        'CROSS_RED_ZONE',
        'SIM_GPS_OFF',
        'SIM_OFFLINE',
      ])
      .optional()
      .default('AUTO'),
    preRollSeconds: z.number().int().min(0).max(10).optional().default(3),
  })
  .strict();

// ==============================================================================
// DOSSIER STORY CARD & AUTOMATED MICRO-AWARDS SCHEMAS
// ==============================================================================

export const awardIdSchema = z.enum([
  'CHAMPION',
  'TOP_HUNTER',
  'CLOSEST_CALL',
  'THE_GHOST',
  'MARATHONER',
  'APEX_STRIKE',
]);

export const adminAwardsOverrideSchema = z
  .object({
    awardId: awardIdSchema,
    winnerPlayerId: z.string().trim().max(100).nullable(),
    excludePlayerId: z.string().trim().max(100).optional(),
    reason: z.string().trim().min(2).max(240),
  })
  .strict();

export const adminAwardsSettingsSchema = z
  .object({
    awardsPubliclyVisible: z.boolean().optional(),
    storyHandleText: z.string().trim().max(60).optional(),
    storyEventLabel: z.string().trim().min(2).max(80).optional(),
    displayAwardsCarouselActive: z.boolean().optional(),
    ghostMinDistanceMeters: z.number().min(5).max(150).optional(),
  })
  .strict();

// ==============================================================================
// 60-SECOND CINEMATIC TIME-LAPSE REPLAY SCHEMAS
// ==============================================================================

export const adminReplaySettingsSchema = z
  .object({
    replayPublished: z.boolean().optional(),
    replayPrivacyMode: z.enum(['FULL_NAMES', 'CALLSIGN_ONLY', 'ANONYMOUS']).optional(),
    displayReplayActive: z.boolean().optional(),
  })
  .strict();

export const adminGpsPurgeSchema = z
  .object({
    purgeLiveLocations: z.boolean().optional().default(true),
    purgeCompiledReplay: z.boolean().optional().default(false),
  })
  .strict();

// ==============================================================================
// MC / CASTER CONSOLE (`/admin/cast`) SCHEMAS
// ==============================================================================

export const casterAuthSchema = z
  .object({
    pin: z.string().trim().min(4).max(24),
  })
  .strict();

export const casterCueActionSchema = z
  .object({
    cueId: z.string().trim().min(1).max(120),
    action: z.enum(['SPOKEN', 'DISMISSED', 'PUSH_BANNER']),
  })
  .strict();

export const casterAnnounceSchema = z
  .object({
    text: z.string().trim().min(3).max(110),
    level: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('INFO'),
  })
  .strict();

export const casterWaveControlSchema = z
  .object({
    action: z.enum(['LAUNCH_WAVE', 'END_WAVE']),
    durationSeconds: z.number().int().min(30).max(900).optional().default(180),
    requiresCheckpointScan: z.boolean().optional().default(false),
  })
  .strict();

export const adminCasterSettingsSchema = z
  .object({
    allowDarkPhaseProximityCues: z.boolean().optional(),
    minPlayersInSectorForCallout: z.number().int().min(2).max(6).optional(),
    castAllowNamedStreaks: z.boolean().optional(),
    castCueCooldownSeconds: z.number().int().min(30).max(180).optional(),
    castRefreshIntervalSec: z.number().int().min(8).max(30).optional(),
    casterCanTriggerDisplayBanners: z.boolean().optional(),
    casterCanTriggerWaves: z.boolean().optional(),
    casterHinglishFlavor: z.boolean().optional(),
  })
  .strict();

// ==============================================================================
// `MY PASS` QR, `INTERMISSION` SAFE-HOUSE & ROUND 2 RESHUFFLE SCHEMAS
// ==============================================================================

export const passDeskAuthSchema = z
  .object({
    pin: z.string().trim().min(4).max(24),
  })
  .strict();

export const passScanSchema = z
  .object({
    qrPayloadOrCode: z.string().trim().min(3).max(256),
    benefit: z.enum(['REFRESHMENT', 'JAMMING', 'COMBINED']),
    deskLabel: z.string().trim().max(48).optional().default('Auditorium Desk'),
    method: z.enum(['QR', 'MANUAL']).optional().default('QR'),
    confirmManual: z.boolean().optional().default(false),
  })
  .strict();

export const passSettingsSchema = z
  .object({
    passRedemptionMode: z.enum(['SEPARATE_BENEFITS', 'COMBINED_SINGLE_SCAN']).optional(),
    passRedemptionOpen: z.boolean().optional(),
    refreshmentOpen: z.boolean().optional(),
    jammingOpen: z.boolean().optional(),
    allowDisqualifiedPassAccess: z.boolean().optional(),
    passVenueLabel: z.string().trim().min(2).max(80).optional(),
  })
  .strict();

export const passOverrideSchema = z
  .object({
    action: z.enum(['MARK_REDEEMED', 'UNDO_REDEMPTION']),
    benefit: z.enum(['REFRESHMENT', 'JAMMING', 'COMBINED']),
    note: z.string().trim().max(240).optional().default('Admin override'),
  })
  .strict();

export const adminIntermissionSchema = z
  .object({
    action: z.enum(['START', 'UPDATE', 'END']),
    durationMinutes: z.number().int().min(5).max(180).optional(),
    resumeAtMs: z.number().finite().positive().nullable().optional(),
    actLabel: z.string().trim().min(2).max(60).optional(),
    venueLabel: z.string().trim().min(2).max(80).optional(),
    openPassDesk: z.boolean().optional().default(true),
    closePassDeskOnEnd: z.boolean().optional().default(false),
  })
  .strict();

export const adminReshuffleLoopSchema = z
  .object({
    commitMode: z.enum(['STAGE_FOR_DISPATCH', 'APPLY_NOW']).optional(),
  })
  .strict();

// ==============================================================================
// FREE-FOR-ALL PHOTO-TAG & 1-2s REVIEW DASHBOARD SCHEMAS
// ==============================================================================

export const reviewerAuthSchema = z
  .object({
    pin: z.string().trim().min(4).max(24),
  })
  .strict();

export const photoTagSubmitSchema = z
  .object({
    claimedTargetPublicCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^BLK-\d{1,4}$/)
      .nullable()
      .optional(),
    note: z.string().trim().max(160).optional().default(''),
    clientCapturedAtMs: z.number().finite().positive(),
    clientGps: z
      .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        accuracyMeters: z.number().finite().min(0).max(500),
      })
      .strict()
      .nullable()
      .optional(),
    evidence: z
      .object({
        mimeType: z.enum(['image/jpeg', 'image/webp']),
        base64: z.string().min(32).max(265_000),
        width: z.number().int().min(32).max(2000),
        height: z.number().int().min(32).max(2000),
        captureSource: z.enum(['LIVE_CAMERA', 'FILE_UPLOAD', 'DEMO_SYNTHETIC']),
      })
      .strict(),
  })
  .strict();

export const photoTagDecisionSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT', 'ESCALATE', 'ISSUE_DQ']),
    resolvedTargetPublicCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^BLK-\d{1,4}$/)
      .optional(),
    rejectReason: z
      .enum([
        'BLURRY_OR_UNREADABLE',
        'NO_BIB_OR_FACE_PROOF',
        'OUT_OF_RANGE_OR_OBSTRUCTED',
        'INVALID_ZONE',
        'TARGET_EXEMPT',
        'CONTACT_VIOLATION',
        'STALE_OR_SCREEN_PHOTO',
        'SUPERSEDED_BY_EARLIER_CAPTURE',
        'SUPERSEDED_HUNTER_ELIMINATED',
        'DUPLICATE_SUBMISSION',
        'OTHER',
      ])
      .optional(),
    dqTargetRole: z.enum(['TARGET', 'HUNTER']).optional(),
    dqReason: z
      .enum([
        'COVERED_BIB',
        'MASKED_FACE',
        'VANDALISM',
        'PRIVACY_VIOLATION',
        'CONTACT_VIOLATION',
        'SCREEN_PHOTO_CHEAT',
        'OTHER',
      ])
      .optional(),
    reviewNote: z.string().trim().max(240).optional().default(''),
    overrideEarlierConflict: z.boolean().optional().default(false),
  })
  .strict();
