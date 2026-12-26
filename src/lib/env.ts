// ==============================================================================
// BLACKOUT // FAIL-CLOSED SERVER ENVIRONMENT & SECRET VALIDATION
// Never import this file from Client Components!
// Zero hardcoded fallback secrets in production (`NODE_ENV === 'production'`).
// ==============================================================================

const isProd = process.env.NODE_ENV === 'production';

function readSecret(
  primaryKey: string,
  fallbackEnvKeys: string[],
  devDefault: string,
  minLength = 16
): string {
  const keys = [primaryKey, ...fallbackEnvKeys];
  for (const k of keys) {
    const val = process.env[k]?.trim();
    if (val && val.length >= minLength) {
      return val;
    }
  }
  if (isProd) {
    throw new Error(
      `[BLACKOUT SECURITY] Missing or weak required secret: ${primaryKey} (min ${minLength} chars).`
    );
  }
  return devDefault;
}

export function getSessionSigningSecret(): string {
  return readSecret(
    'SESSION_SIGNING_SECRET',
    ['SESSION_SECRET'],
    'blackout-dev-only-session-signing-secret-do-not-use-in-prod',
    16
  );
}

export function getCheckpointHmacSecret(): string {
  return readSecret(
    'CHECKPOINT_HMAC_SECRET',
    ['SESSION_SIGNING_SECRET', 'SESSION_SECRET'],
    'blackout-dev-only-checkpoint-hmac-secret-do-not-use-in-prod',
    16
  );
}

export function getRateLimitSalt(): string {
  return readSecret(
    'RATE_LIMIT_SALT',
    ['BACKUP_CODE_SALT', 'SESSION_SIGNING_SECRET', 'SESSION_SECRET'],
    'blackout-dev-only-rate-limit-salt',
    12
  );
}

export function getBackupCodeSaltStrict(): string {
  return readSecret(
    'BACKUP_CODE_SALT',
    [],
    'blackout-dev-only-backup-code-salt',
    12
  );
}

export function isAppCheckEnforced(): boolean {
  return process.env.ENABLE_APP_CHECK === 'true';
}

export function isDemoModeAllowed(): boolean {
  return process.env.ALLOW_DEMO_MODE !== 'false';
}

export function isCampusNatRelaxedEnv(): boolean {
  return process.env.CAMPUS_NAT_RELAXED_IP_LIMITS === 'true';
}

/**
 * Optional least-privilege Pass Desk PIN hash (SHA-256 hex digest).
 * Does NOT crash boot if unset — `/api/passes/auth` returns `503 DESK_PIN_NOT_CONFIGURED`.
 */
export function getPassDeskPinHash(): string | null {
  const hash = process.env.PASS_DESK_PIN_HASH?.trim().toLowerCase() || '';
  if (hash && /^[0-9a-f]{64}$/.test(hash)) return hash;
  return null;
}

/**
 * Optional least-privilege Photo Verification Desk PIN hash (SHA-256 hex digest).
 * Does NOT crash boot if unset — `/api/review/auth` returns `503 REVIEWER_PIN_NOT_CONFIGURED`.
 */
export function getReviewerPinHash(): string | null {
  const hash = process.env.REVIEWER_PIN_HASH?.trim().toLowerCase() || '';
  if (hash && /^[0-9a-f]{64}$/.test(hash)) return hash;
  return null;
}

/**
 * Redacts sensitive tokens/secrets before printing errors to server logs.
 */
export function redactForLog(input: unknown): string {
  const str = input instanceof Error ? `${input.name}: ${input.message}` : String(input);
  return str
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]')
    .replace(/(qrToken|backupCode|joinCode|sessionToken|tokenOrCode)["']?\s*[:=]\s*["']?[^"'\s,}]+/gi, '$1=[REDACTED]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[HEX_REDACTED]');
}
