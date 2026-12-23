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
    reason: z.enum(['SAFE_ZONE', 'PHYSICAL_CONTACT', 'ACCIDENTAL_SCAN', 'OTHER']),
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
    durationMinutes: z.number().min(1).max(60).default(12),
    instructions: z.string().trim().max(240).optional(),
    requireRotatingCode: z.boolean().optional().default(false),
    verificationMode: z.enum(['PIN_REQUIRED', 'STATIC_QR_ONLY']).optional(),
    pinRotationSeconds: z.number().int().min(0).max(900).optional(),
    isRapidPulse: z.boolean().optional().default(false),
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
  'WRISTBAND_REMOVED',
  'QR_COVERED_OR_HIDDEN',
  'REFUSED_SCAN',
  'BADGE_TAMPERED',
  'BLOCKING_OR_SHIELD',
  'EXTERNAL_COLLUSION',
  'UNAUTHORIZED_TRACKER',
  'OTHER',
]);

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
    reason: complianceReasonSchema.default('WRISTBAND_REMOVED'),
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
