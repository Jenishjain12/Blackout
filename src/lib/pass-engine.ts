// ==============================================================================
// BLACKOUT // DIGITAL-ONLY `MY PASS` QR ENGINE (FOOD & JAMMING)
// Strict token separation (`BLK:PASS:<128-bit hex>`), indexed single-doc lookup,
// zero paper printing, CSV formula neutralization.
// ==============================================================================

import crypto from 'node:crypto';
import { buildPassQrPayload } from '@/lib/qr-utils';
import type {
  PassActorRole,
  PassBenefit,
  PassConfig,
  PassRedemptionSlot,
  PlayerAdminDoc,
  PlayerPrivatePassView,
} from '@/types/game';

export const DEFAULT_PASS_CONFIG: PassConfig = {
  passRedemptionMode: 'SEPARATE_BENEFITS',
  passRedemptionOpen: false,
  refreshmentOpen: true,
  jammingOpen: true,
  allowDisqualifiedPassAccess: false,
  passVenueLabel: 'Gyanmandir Auditorium',
};

export function generatePassToken(): string {
  return crypto.randomBytes(16).toString('hex'); // 128-bit CSPRNG hex
}

export function hashPassToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function createPassTokenBundle(): {
  passToken: string;
  passTokenHash: string;
  passVersion: number;
  revokedPassTokenHashes: string[];
} {
  const passToken = generatePassToken();
  return {
    passToken,
    passTokenHash: hashPassToken(passToken),
    passVersion: 1,
    revokedPassTokenHashes: [],
  };
}

export function buildPlayerPrivatePassView(input: {
  player: Pick<
    PlayerAdminDoc,
    | 'status'
    | 'passToken'
    | 'passVersion'
    | 'refreshmentRedemption'
    | 'jammingRedemption'
  >;
  passConfig?: Partial<PassConfig> | null;
}): PlayerPrivatePassView | null {
  const { player } = input;
  if (!player.passToken) return null;
  const cfg: PassConfig = { ...DEFAULT_PASS_CONFIG, ...(input.passConfig ?? {}) };
  const eligible =
    player.status === 'ALIVE' ||
    player.status === 'ELIMINATED' ||
    player.status === 'CHECKED_IN' ||
    (player.status === 'DISQUALIFIED' && cfg.allowDisqualifiedPassAccess);

  return {
    qrPayload: buildPassQrPayload(player.passToken),
    passVersion: player.passVersion ?? 1,
    eligible,
    refreshmentRedeemedAt: player.refreshmentRedemption?.redeemed
      ? player.refreshmentRedemption.redeemedAt ?? null
      : null,
    jammingRedeemedAt: player.jammingRedemption?.redeemed
      ? player.jammingRedemption.redeemedAt ?? null
      : null,
    redemptionMode: cfg.passRedemptionMode,
    passOpen: cfg.passRedemptionOpen,
    venueLabel: cfg.passVenueLabel,
  };
}

export type PassPlanResult =
  | {
      ok: true;
      benefitRecorded: PassBenefit;
      refreshmentSlot: PassRedemptionSlot | null;
      jammingSlot: PassRedemptionSlot | null;
      updateRefreshment: boolean;
      updateJamming: boolean;
    }
  | {
      ok: false;
      httpStatus: number;
      code:
        | 'DESK_CLOSED'
        | 'BENEFIT_CLOSED'
        | 'PLAYER_DISQUALIFIED'
        | 'ALREADY_REDEEMED';
      message: string;
      existingRedemption?: {
        redeemedAt: number | null;
        deskLabel: string | null;
        actorRole: PassActorRole | null;
      };
    };

/**
 * Pure redemption state-machine planner (unit-testable).
 * Enforces eligibility, desk open toggles, and SEPARATE vs COMBINED single-use rules.
 */
export function planPassRedemption(input: {
  player: Pick<
    PlayerAdminDoc,
    'status' | 'displayName' | 'refreshmentRedemption' | 'jammingRedemption'
  >;
  requestedBenefit: PassBenefit;
  passConfig: PassConfig;
  actorId: string;
  actorRole: PassActorRole;
  deskLabel: string | null;
  method: 'QR' | 'MANUAL' | 'ADMIN_OVERRIDE';
  nowMs: number;
}): PassPlanResult {
  const { player, requestedBenefit, passConfig, actorId, actorRole, deskLabel, method, nowMs } =
    input;

  if (method !== 'ADMIN_OVERRIDE') {
    if (!passConfig.passRedemptionOpen) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'DESK_CLOSED',
        message: 'Pass desk is currently closed.',
      };
    }
    if (
      requestedBenefit === 'REFRESHMENT' &&
      passConfig.passRedemptionMode === 'SEPARATE_BENEFITS' &&
      !passConfig.refreshmentOpen
    ) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'BENEFIT_CLOSED',
        message: 'Refreshment / Food counter is currently closed.',
      };
    }
    if (
      requestedBenefit === 'JAMMING' &&
      passConfig.passRedemptionMode === 'SEPARATE_BENEFITS' &&
      !passConfig.jammingOpen
    ) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'BENEFIT_CLOSED',
        message: 'Jamming entry door is currently closed.',
      };
    }
  }

  if (player.status === 'DISQUALIFIED' && !passConfig.allowDisqualifiedPassAccess && method !== 'ADMIN_OVERRIDE') {
    return {
      ok: false,
      httpStatus: 403,
      code: 'PLAYER_DISQUALIFIED',
      message: 'Disqualified player — pass access blocked unless Admin overrides.',
    };
  }

  const slot: PassRedemptionSlot = {
    redeemed: true,
    redeemedAt: nowMs,
    redeemedByActorId: actorId,
    redeemedByRole: actorRole,
    deskLabel: deskLabel || null,
    method,
  };

  if (passConfig.passRedemptionMode === 'COMBINED_SINGLE_SCAN' || requestedBenefit === 'COMBINED') {
    const existing =
      player.refreshmentRedemption?.redeemed
        ? player.refreshmentRedemption
        : player.jammingRedemption?.redeemed
          ? player.jammingRedemption
          : null;
    if (existing) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ALREADY_REDEEMED',
        message: `${player.displayName}'s combined pass was already redeemed.`,
        existingRedemption: {
          redeemedAt: existing.redeemedAt,
          deskLabel: existing.deskLabel,
          actorRole: existing.redeemedByRole,
        },
      };
    }
    return {
      ok: true,
      benefitRecorded: 'COMBINED',
      refreshmentSlot: slot,
      jammingSlot: slot,
      updateRefreshment: true,
      updateJamming: true,
    };
  }

  if (requestedBenefit === 'REFRESHMENT') {
    const existing = player.refreshmentRedemption?.redeemed ? player.refreshmentRedemption : null;
    if (existing) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ALREADY_REDEEMED',
        message: `${player.displayName} already claimed Refreshment / Food.`,
        existingRedemption: {
          redeemedAt: existing.redeemedAt,
          deskLabel: existing.deskLabel,
          actorRole: existing.redeemedByRole,
        },
      };
    }
    return {
      ok: true,
      benefitRecorded: 'REFRESHMENT',
      refreshmentSlot: slot,
      jammingSlot: null,
      updateRefreshment: true,
      updateJamming: false,
    };
  }

  const existing = player.jammingRedemption?.redeemed ? player.jammingRedemption : null;
  if (existing) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'ALREADY_REDEEMED',
      message: `${player.displayName} already entered Jamming.`,
      existingRedemption: {
        redeemedAt: existing.redeemedAt,
        deskLabel: existing.deskLabel,
        actorRole: existing.redeemedByRole,
      },
    };
  }
  return {
    ok: true,
    benefitRecorded: 'JAMMING',
    refreshmentSlot: null,
    jammingSlot: slot,
    updateRefreshment: false,
    updateJamming: true,
  };
}

/** Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`). */
export function neutralizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const trimmed = str.length > 0 && /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  const escaped = trimmed.replace(/"/g, '""');
  return /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
}

export function buildPassesCsv(
  rows: Array<{
    publicCode: string;
    displayName: string;
    branch: string;
    year: string;
    status: string;
    refreshmentClaimed: string;
    refreshmentAt: string;
    refreshmentDesk: string;
    jammingEntered: string;
    jammingAt: string;
    jammingDesk: string;
    duplicateAttempts: number;
  }>
): string {
  const header = [
    'PublicCode',
    'Name',
    'Branch',
    'Year',
    'Status',
    'RefreshmentClaimed',
    'RefreshmentAt',
    'RefreshmentDesk',
    'JammingEntered',
    'JammingAt',
    'JammingDesk',
    'DuplicateAttempts',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.publicCode,
        r.displayName,
        r.branch,
        r.year,
        r.status,
        r.refreshmentClaimed,
        r.refreshmentAt,
        r.refreshmentDesk,
        r.jammingEntered,
        r.jammingAt,
        r.jammingDesk,
        r.duplicateAttempts,
      ]
        .map(neutralizeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}
