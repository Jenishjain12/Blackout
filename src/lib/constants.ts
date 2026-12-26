import type { ComplianceReason, GamePhase, SectorDoc } from '@/types/game';

export const GAME_STATE_DOC_ID = 'current';
export const DEFAULT_GAME_ID = 'blackout-pravah-2027';

export const TAG_ALLOWED_PHASES: ReadonlySet<GamePhase> = new Set<GamePhase>([
  'OPEN_HUNT',
  'SHRINKING_ZONE',
  'FINALE_1V1',
]);

// Badge Compliance & Strike System policy
export const COMPLIANCE_ALLOWED_REPORT_PHASES: ReadonlySet<GamePhase> = new Set<GamePhase>([
  'OPEN_HUNT',
  'SHRINKING_ZONE',
  'FINALE_1V1',
]);
export const COMPLIANCE_MARSHAL_FLAG_PHASES: ReadonlySet<GamePhase> = new Set<GamePhase>([
  'HEAD_START',
  'OPEN_HUNT',
  'SHRINKING_ZONE',
  'FINALE_1V1',
]);
export const COMPLIANCE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes after dismissal
export const COMPLIANCE_MAX_REPORTS_PER_GAME = 4;

export const COMPLIANCE_REASON_LABELS: Record<ComplianceReason, string> = {
  BACK_QR_REMOVED: 'Back QR Placard Removed',
  BACK_QR_COVERED_OR_BAG: 'Covered by Backpack / Jacket / Hair',
  WALL_PINNING_BLOCK: 'Pressing Back Against Wall / Pillar',
  REFUSED_SCAN: 'Refused Access / Turned Away Blocking Scan',
  BADGE_TAMPERED: 'Damaged / Folded / Glare-Taped QR',
  BLOCKING_OR_SHIELD: 'Human Shield / Blocking',
  EXTERNAL_COLLUSION: 'External Collusion / Spies',
  UNAUTHORIZED_TRACKER: 'Unauthorized Tracker (Critical)',
  OTHER: 'Other Compliance Issue',
  // Legacy labels mapped cleanly for older DB records
  WRISTBAND_REMOVED: 'Back QR Placard Removed (Legacy)',
  QR_COVERED_OR_HIDDEN: 'QR Covered / Hidden (Legacy)',
};

export const COMPLIANCE_DEFAULT_WARNING_MESSAGES: Record<ComplianceReason, string> = {
  BACK_QR_REMOVED:
    'Wear your A5 BLACKOUT QR placard flat and unobstructed on your outermost upper back (or back of your backpack). Removing it is a rule violation.',
  BACK_QR_COVERED_OR_BAG:
    'Keep loose jackets, hair, bags, or straps clear of your back QR placard and 4-digit backup code at all times.',
  WALL_PINNING_BLOCK:
    'Do not deliberately press your back flat against walls, pillars, or trees to hide your QR placard.',
  REFUSED_SCAN:
    'When cleanly approached from behind outside a Safe Zone, do not block or turn away to refuse a valid back QR scan.',
  BADGE_TAMPERED:
    'Your back QR placard must remain flat, intact, and matte-readable. Report accidental damage immediately to a Marshal desk.',
  BLOCKING_OR_SHIELD:
    'Friends may not form human walls, lock arms, or stand behind you to block a fair scan.',
  EXTERNAL_COLLUSION:
    'Unregistered bystanders may not scout, relay locations, or share screenshots of players or checkpoints.',
  UNAUTHORIZED_TRACKER:
    'AirTags, Bluetooth/GPS trackers, and searching personal bags are strictly prohibited and carry instant disqualification.',
  OTHER:
    'Follow all BLACKOUT back-placard visibility and fair-play rules. A repeat confirmed violation may lead to disqualification.',
  WRISTBAND_REMOVED:
    'Wear your A5 BLACKOUT QR placard flat and unobstructed on your outermost upper back at all times.',
  QR_COVERED_OR_HIDDEN:
    'Keep loose jackets, hair, or backpacks clear of your back QR placard and 4-digit backup code.',
};

export const DEFAULT_PIN_ROTATION_SECONDS = 300; // 5 minutes
export const DEFAULT_AUTO_DQ_MISSED_WAVES = 2;
export const DEVICE_SESSION_COOKIE_NAME = 'blackout_device_session';

// GPS Tracking Presets (quota-friendly Spark default!)
export const GPS_PRESET_CONFIG = {
  SPARK_SAVER_60S: {
    label: 'Spark Saver (60s)',
    uploadIntervalSec: 60,
    minMoveMeters: 25,
    minThrottleSec: 25,
  },
  BALANCED_20S: {
    label: 'Balanced (20s)',
    uploadIntervalSec: 20,
    minMoveMeters: 12,
    minThrottleSec: 10,
  },
  FINALE_8S: {
    label: 'Finale Chase (8s)',
    uploadIntervalSec: 8,
    minMoveMeters: 6,
    minThrottleSec: 5,
  },
} as const;

export const DEFAULT_GPS_SETTINGS = {
  gpsEnabled: true,
  trackingPreset: 'SPARK_SAVER_60S' as const,
  // Intentionally uncalibrated approximate city-level center — Admin MUST calibrate in /admin → Zones & GPS
  campusCenter: {
    lat: 26.82,
    lng: 75.86,
    defaultZoom: 17,
    isCalibrated: false,
  },
  maxAllowedAccuracyMeters: 35,
  redZoneEdgeBufferMeters: 0,
  redZoneConsecutiveHitsRequired: 2,
  redZoneGraceSeconds: 12,
  redZoneEnforcementMode: 'ELIMINATE_AND_BRIDGE' as const,
  restrictionReleaseMode: 'MARSHAL_OR_ADMIN_APPROVAL' as const,
  safeZonePolicy: 'ELIMINATE_IMMEDIATELY' as const,
  safeZoneMaxAccuracyMeters: 25,
  safeZoneEdgeBufferMeters: 3,
  safeZoneLiveHitsRequired: 1,
  safeZoneRevealHitsRequired: 1,
  dualFinalistViolationMode: 'ADMIN_REVIEW' as const,
  yellowZonesEnabled: true,
  defaultYellowBufferMeters: 12,
  boundaryYellowBufferMeters: 10,
  yellowTimerSeconds: 20,
  yellowGraceSeconds: 3,
  yellowMaxAccuracyMeters: 28,
  yellowExitHysteresisMeters: 3,
  yellowTimerPolicy: 'RESUME_ON_QUICK_REENTRY' as const,
  yellowReentryCooldownSeconds: 15,
  hunterVisibilityMode: 'WAVE_ONLY_LIVE' as const,
  targetFuzzMeters: 0,
  waveRadarRefreshSeconds: 10,
  waveDurationSeconds: 180,
  waveIntervalMinutes: 20,
  waveEndLastPinGraceSeconds: 0,
  waveAlsoShowsAnonymousCrowd: false,
  autoRevealAfterWave: false,
  revealDurationSeconds: 10,
  revealIdentityMode: 'TARGET_HIGHLIGHTED' as const,
  maxSnapshotAgeSeconds: 120,
  marshalCanViewAllGps: false,
  teleportSpeedThresholdMps: 12,
  livenessWatchdogEnabled: true,
  livenessEnforcementMode: 'AUTO_ELIMINATE' as const,
  gpsOffTimeoutSeconds: 300,
  offlineTimeoutSeconds: 300,
  appClosedTimeoutSeconds: 300,
  staleWarningAfterSeconds: 75,
  livenessGraceSeconds: 10,
  livenessReentryCooldownSeconds: 60,
  roundResumeGraceSeconds: 90,
};

export const LIVENESS_LIVE_DEVICE_RULE =
  'Live Device Rule (5-Min Limit): Keep your phone online, GPS enabled, and BLACKOUT open during active rounds. Turning off Location, disconnecting Internet, or closing the app starts a 5-minute recovery countdown—failing to restore connection/GPS before zero results in elimination. If your phone battery dies, visit a Marshal immediately for a phone-swap exemption.';

export const REVEAL_EXPIRY_GRACE_MS = 2000;
export const GPS_SAFE_HYSTERESIS_METERS = 10;
export const GENERIC_BADGE_ERROR_MESSAGE =
  'Invalid or inactive badge — verify your assigned target or ask a Marshal if this badge looks replaced.';
export const GENERIC_CLAIM_ERROR_MESSAGE = 'Invalid or already claimed code.';

export const COMPLIANCE_REMINDER_BROADCAST =
  'Event Control: Keep your A5 back QR placard flat and unobstructed on your outermost upper back or backpack. Violations carry strikes and removal.';

export const PHASE_LABELS: Record<GamePhase, string> = {
  LOBBY: 'STANDBY LOBBY',
  HEAD_START: 'HEAD START',
  OPEN_HUNT: 'OPEN HUNT',
  SHRINKING_ZONE: 'SHRINKING ZONE',
  FINALE_1V1: '1v1 FINALE',
  PAUSED: 'PAUSED',
  ENDED: 'ROUND ENDED',
};

export const PHASE_SHORT_LABELS: Record<GamePhase, string> = {
  LOBBY: 'LOBBY',
  HEAD_START: 'HEAD START',
  OPEN_HUNT: 'OPEN HUNT',
  SHRINKING_ZONE: 'SHRINKING',
  FINALE_1V1: '1v1 FINALE',
  PAUSED: 'PAUSED',
  ENDED: 'ENDED',
};

// Rate limit policy for 4-digit backup code brute-force protection
export const BACKUP_CODE_MAX_ATTEMPTS = 5;
export const BACKUP_CODE_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
export const BACKUP_CODE_LOCKOUT_MS = 3 * 60 * 1000; // 3 minutes

// Dispute filing window after elimination
export const DISPUTE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

// Marshal cookie name
export const MARSHAL_COOKIE_NAME = 'blackout_marshal_session';

// Default permanent Safe Zones (editable in /admin)
export const DEFAULT_SAFE_ZONES: string[] = [
  'All ongoing classrooms & lecture theatres',
  'Academic laboratories & workshops',
  'Gyandan Resource Centre (Central Library)',
  'Washrooms, medical room & drinking-water alcoves',
  'Admin block & faculty offices',
  'Stairwells, lifts & registration desk (within 3m)',
];

// Default editable outdoor sectors for SKIT Jaipur schematic SVG map (1000x600 coordinate space)
export const DEFAULT_SECTORS: SectorDoc[] = [
  {
    id: 'main-ground-hub',
    name: 'Main Ground Hub',
    shortCode: 'HUB',
    order: 0,
    isCentralHub: true,
    status: 'ACTIVE',
    description: 'Central outdoor finale hub & main stage perimeter (editable preset).',
    mapGrid: { x: 350, y: 205, w: 300, h: 190 },
  },
  {
    id: 'central-lawn',
    name: 'Central Lawn Perimeter',
    shortCode: 'CLN',
    order: 1,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Open lawn walkway south of academic blocks (editable preset).',
    mapGrid: { x: 350, y: 410, w: 300, h: 145 },
  },
  {
    id: 'canteen-outskirts',
    name: 'Canteen Outskirts',
    shortCode: 'CNT',
    order: 2,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Outdoor plaza outside canteen seating (indoor counter off-limits).',
    mapGrid: { x: 50, y: 205, w: 280, h: 190 },
  },
  {
    id: 'oat-perimeter',
    name: 'OAT Perimeter',
    shortCode: 'OAT',
    order: 3,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Open Air Theatre steps & surrounding shaded walkway.',
    mapGrid: { x: 670, y: 205, w: 280, h: 190 },
  },
  {
    id: 'north-walkway',
    name: 'North Walkway',
    shortCode: 'NWL',
    order: 4,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Outer promenade along the northern academic lawns.',
    mapGrid: { x: 50, y: 45, w: 600, h: 145 },
  },
  {
    id: 'east-courtyard',
    name: 'East Courtyard',
    shortCode: 'ECT',
    order: 5,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Open plaza adjacent to the eastern amphitheatre path.',
    mapGrid: { x: 670, y: 45, w: 280, h: 145 },
  },
  {
    id: 'parking-side-lawn',
    name: 'Parking Side Lawn',
    shortCode: 'PSL',
    order: 6,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Perimeter lawn bordering the student entry walkway.',
    mapGrid: { x: 50, y: 410, w: 280, h: 145 },
  },
  {
    id: 'south-gate-promenade',
    name: 'South Gate Promenade',
    shortCode: 'SGP',
    order: 7,
    isCentralHub: false,
    status: 'ACTIVE',
    description: 'Wide outer avenue near the south fest arch.',
    mapGrid: { x: 670, y: 410, w: 280, h: 145 },
  },
];

// Realistic student personas used strictly by Committee Demo Mode (`isDemo: true`)
export const DEMO_PERSONAS: Array<{
  displayName: string;
  branch: string;
  year: string;
  rollOrRegNo: string;
}> = [
  { displayName: 'Aarav Sharma', branch: 'CSE', year: '3rd', rollOrRegNo: 'DEMO-23ESKCS001' },
  { displayName: 'Priya Rathore', branch: 'IT', year: '2nd', rollOrRegNo: 'DEMO-24ESKIT012' },
  { displayName: 'Kabir Meena', branch: 'ECE', year: '4th', rollOrRegNo: 'DEMO-22ESKEC019' },
  { displayName: 'Ananya Verma', branch: 'CSE', year: '2nd', rollOrRegNo: 'DEMO-24ESKCS034' },
  { displayName: 'Rohan Agarwal', branch: 'AI&DS', year: '3rd', rollOrRegNo: 'DEMO-23ESKAD007' },
  { displayName: 'Ishita Jain', branch: 'CSE', year: '1st', rollOrRegNo: 'DEMO-25ESKCS041' },
  { displayName: 'Devansh Pareek', branch: 'ME', year: '3rd', rollOrRegNo: 'DEMO-23ESKME015' },
  { displayName: 'Meera Joshi', branch: 'IT', year: '4th', rollOrRegNo: 'DEMO-22ESKIT008' },
  { displayName: 'Siddharth Nair', branch: 'CSE', year: '2nd', rollOrRegNo: 'DEMO-24ESKCS067' },
  { displayName: 'Kavya Chouhan', branch: 'EE', year: '3rd', rollOrRegNo: 'DEMO-23ESKEE022' },
  { displayName: 'Vihaan Saxena', branch: 'AI&DS', year: '2nd', rollOrRegNo: 'DEMO-24ESKAD029' },
  { displayName: 'Diya Kulkarni', branch: 'ECE', year: '1st', rollOrRegNo: 'DEMO-25ESKEC011' },
  { displayName: 'Arjun Choudhary', branch: 'CE', year: '4th', rollOrRegNo: 'DEMO-22ESKCE004' },
  { displayName: 'Niharika Gupta', branch: 'CSE', year: '3rd', rollOrRegNo: 'DEMO-23ESKCS088' },
  { displayName: 'Tanmay Bhatia', branch: 'IT', year: '2nd', rollOrRegNo: 'DEMO-24ESKIT053' },
  { displayName: 'Sanya Mathur', branch: 'AI&DS', year: '1st', rollOrRegNo: 'DEMO-25ESKAD016' },
];
