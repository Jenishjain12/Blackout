import { z } from 'zod';

export const joinCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{6}$/, 'Enter a valid 6-character claim code.');

export const claimBadgeSchema = z.object({
  joinCode: z.string().trim().min(4).max(128),
  displayHint: z.string().max(120).optional(),
});

export const acceptRulesSchema = z.object({
  accepted: z.literal(true, {
    errorMap: () => ({ message: 'You must accept the safety rules to enter.' }),
  }),
});

export const tagRequestSchema = z.object({
  method: z.enum(['QR', 'CODE']),
  tokenOrCode: z.string().trim().min(4).max(256),
  sectorId: z.string().trim().max(80).optional(),
  idempotencyKey: z.string().trim().max(100).optional(),
});

export const checkpointRequestSchema = z.object({
  checkpointToken: z.string().trim().min(4).max(256),
  waveCode: z.string().trim().max(16).optional(),
});

export const sectorCheckInSchema = z.object({
  sectorId: z.string().trim().min(1).max(80),
});

export const disputeRequestSchema = z.object({
  reason: z.enum(['SAFE_ZONE', 'PHYSICAL_CONTACT', 'ACCIDENTAL_SCAN', 'OTHER']),
  note: z.string().trim().min(4, 'Add a brief note explaining the violation.').max(400),
});

export const marshalAuthSchema = z.object({
  pin: z.string().trim().min(4).max(16),
  marshalId: z.string().trim().max(24).optional(),
});

export const marshalCheckInSchema = z.object({
  playerId: z.string().trim().min(1).max(100),
  checkedIn: z.boolean(),
});

export const marshalManualTagSchema = z.object({
  hunterPlayerId: z.string().trim().min(1).max(100),
  targetVerificationCode: z.string().trim().min(4).max(256),
  sectorId: z.string().trim().max(80).optional(),
  note: z.string().trim().max(240).optional(),
});

export const marshalResetDeviceSchema = z.object({
  playerId: z.string().trim().min(1).max(100),
});

export const playerImportEntrySchema = z.object({
  displayName: z.string().trim().min(2).max(80),
  branch: z.string().trim().min(1).max(32).default('CSE'),
  year: z.string().trim().min(1).max(16).default('1st'),
  rollOrRegNo: z.string().trim().max(40).optional().default(''),
});

export const adminImportPlayersSchema = z.object({
  players: z.array(playerImportEntrySchema).min(1).max(500),
  autoCheckIn: z.boolean().optional().default(false),
});

export const adminLateJoinSchema = z.object({
  displayName: z.string().trim().min(2).max(80),
  branch: z.string().trim().min(1).max(32).default('CSE'),
  year: z.string().trim().min(1).max(16).default('1st'),
  rollOrRegNo: z.string().trim().max(40).optional().default(''),
  spliceIntoLoop: z.boolean().optional().default(true),
});

export const adminPhaseSchema = z.object({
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
});

export const adminBuildLoopSchema = z.object({
  headStartMinutes: z.number().min(0).max(120).optional().default(10),
  includeRegistered: z.boolean().optional().default(false),
});

export const adminTriggerWaveSchema = z.object({
  durationMinutes: z.number().min(1).max(60).default(12),
  instructions: z.string().trim().max(240).optional(),
  requireRotatingCode: z.boolean().optional().default(false),
});

export const adminSectorUpdateSchema = z.object({
  sectors: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        name: z.string().trim().min(2).max(80),
        shortCode: z.string().trim().min(1).max(8),
        order: z.number().int().min(0).max(99),
        isCentralHub: z.boolean().default(false),
        status: z.enum(['ACTIVE', 'CLOSING_SOON', 'LOCKED']),
        description: z.string().trim().max(200).default(''),
        mapGrid: z.object({
          x: z.number().min(0).max(1000),
          y: z.number().min(0).max(600),
          w: z.number().min(20).max(1000),
          h: z.number().min(20).max(600),
        }),
      })
    )
    .min(1)
    .max(30),
});

export const adminAnnouncementSchema = z.object({
  text: z.string().trim().max(220),
  level: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('INFO'),
  clear: z.boolean().optional().default(false),
});

export const adminDisputeResolveSchema = z.object({
  decision: z.enum(['UPHELD_REVERT', 'DISMISSED']),
  resolutionNote: z.string().trim().max(280).optional().default(''),
  forceOverride: z.boolean().optional().default(false),
});

export const adminSettingsSchema = z.object({
  attributionMode: z.enum(['ANONYMIZED', 'FULL', 'DELAYED']).optional(),
  showLeaderboardNames: z.boolean().optional(),
  postGameRevealUnlocked: z.boolean().optional(),
  safeZones: z.array(z.string().trim().min(2).max(140)).min(1).max(20).optional(),
  title: z.string().trim().min(2).max(80).optional(),
  subtitle: z.string().trim().min(2).max(80).optional(),
});

export const adminDqSchema = z.object({
  reason: z.string().trim().max(200).optional().default('Rule violation'),
});

export const adminDemoSimulateSchema = z.object({
  type: z
    .enum(['AUTO', 'TAG', 'WAVE_START', 'WAVE_CLOSE', 'SHRINK_SECTOR', 'BADGE_REPORT'])
    .optional()
    .default('AUTO'),
});

// ==============================================================================
// BADGE COMPLIANCE, TAMPER REPORTING & STRIKE SCHEMAS
// ==============================================================================

export const complianceReasonSchema = z.enum([
  'WRISTBAND_REMOVED',
  'QR_COVERED_OR_HIDDEN',
  'REFUSED_SCAN',
  'BADGE_TAMPERED',
  'OTHER',
]);

/**
 * NOTE: Strictly does NOT accept `targetId` — server resolves `hunter.targetId`
 * directly from `players_admin` using the authenticated UID.
 */
export const reportBadgeSchema = z.object({
  reason: complianceReasonSchema,
  sectorId: z.string().trim().max(80).optional().nullable(),
  note: z.string().trim().max(280).optional().default(''),
  hasOfflineProof: z.boolean().optional().default(false),
});

export const acknowledgeWarningSchema = z.object({
  warningId: z.string().trim().min(1).max(120),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Confirm that you have restored your badge visibly.' }),
  }),
});

export const marshalComplianceFlagSchema = z.object({
  playerId: z.string().trim().min(1).max(100),
  reason: complianceReasonSchema,
  sectorId: z.string().trim().max(80).optional().nullable(),
  note: z.string().trim().max(280).optional().default(''),
  issueImmediateWarning: z.boolean().optional().default(false),
  adminMessage: z.string().trim().max(280).optional(),
});

export const marshalComplianceWarnSchema = z.object({
  actionNote: z.string().trim().max(240).optional().default(''),
  adminMessage: z.string().trim().max(280).optional(),
});

export const adminComplianceResolveSchema = z.object({
  action: z.enum(['WARN', 'DISMISS', 'DQ', 'FORFEIT_TAG']),
  adminMessage: z.string().trim().max(280).optional(),
  actionNote: z.string().trim().max(280).optional().default(''),
  broadcastReminder: z.boolean().optional().default(false),
  flagFalseReport: z.boolean().optional().default(false),
});

export const adminDirectWarnSchema = z.object({
  reason: complianceReasonSchema.default('WRISTBAND_REMOVED'),
  adminMessage: z.string().trim().max(280).optional(),
  actionNote: z.string().trim().max(240).optional().default(''),
  broadcastReminder: z.boolean().optional().default(false),
});
