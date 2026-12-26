// ==============================================================================
// BLACKOUT QR PAYLOAD CODEC
// Strictly prefixes QR types so scanning the wrong sticker returns a clear message.
// Supports static poster QR (`BLK:CHK:{token}`) AND rotating kiosk QR
// (`BLK:CHK:{checkpointId}:{bucket}:{truncatedHmac}`).
// ==============================================================================

export type QrKind = 'CLAIM' | 'TAG' | 'CHECKPOINT' | 'CHECKPOINT_ROTATING' | 'PASS' | 'UNKNOWN';

export interface ParsedQrPayload {
  kind: QrKind;
  token: string;
  raw: string;
  checkpointId?: string;
  bucket?: number;
  hmac?: string;
}

export const QR_PREFIX_CLAIM = 'BLK:CLAIM:';
export const QR_PREFIX_TAG = 'BLK:TAG:';
export const QR_PREFIX_CHECKPOINT = 'BLK:CHK:';
export const QR_PREFIX_PASS = 'BLK:PASS:';

export function buildPassQrPayload(passToken: string): string {
  return `${QR_PREFIX_PASS}${passToken.trim()}`;
}

export function buildClaimQrPayload(joinCode: string): string {
  return `${QR_PREFIX_CLAIM}${joinCode.trim().toUpperCase()}`;
}

export function buildTagQrPayload(qrToken: string): string {
  return `${QR_PREFIX_TAG}${qrToken.trim()}`;
}

export function buildCheckpointQrPayload(checkpointToken: string): string {
  return `${QR_PREFIX_CHECKPOINT}${checkpointToken.trim()}`;
}

export function parseQrPayload(rawInput: string): ParsedQrPayload {
  const raw = rawInput.trim();
  const upper = raw.toUpperCase();

  if (upper.startsWith(QR_PREFIX_CLAIM)) {
    return {
      kind: 'CLAIM',
      token: raw.slice(QR_PREFIX_CLAIM.length).trim().toUpperCase(),
      raw,
    };
  }
  if (upper.startsWith(QR_PREFIX_PASS)) {
    return {
      kind: 'PASS',
      token: raw.slice(QR_PREFIX_PASS.length).trim(),
      raw,
    };
  }
  if (upper.startsWith(QR_PREFIX_TAG)) {
    return {
      kind: 'TAG',
      token: raw.slice(QR_PREFIX_TAG.length).trim(),
      raw,
    };
  }
  if (upper.startsWith(QR_PREFIX_CHECKPOINT)) {
    const rest = raw.slice(QR_PREFIX_CHECKPOINT.length).trim();
    const parts = rest.split(':');
    if (parts.length === 3 && /^\d+$/.test(parts[1])) {
      return {
        kind: 'CHECKPOINT_ROTATING',
        token: rest,
        raw,
        checkpointId: parts[0],
        bucket: Number(parts[1]),
        hmac: parts[2].toUpperCase(),
      };
    }
    return {
      kind: 'CHECKPOINT',
      token: rest,
      raw,
    };
  }

  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      const url = new URL(raw);
      const claim = url.searchParams.get('claim');
      if (claim) {
        return { kind: 'CLAIM', token: claim.trim().toUpperCase(), raw };
      }
      const chk = url.searchParams.get('chk');
      if (chk) {
        return { kind: 'CHECKPOINT', token: chk.trim(), raw };
      }
    }
  } catch {
    // Ignore malformed URLs
  }

  return { kind: 'UNKNOWN', token: raw, raw };
}

export function describeWrongQrError(
  expected: 'CLAIM' | 'TAG' | 'CHECKPOINT' | 'PASS',
  actual: QrKind
): string {
  if (actual === expected || (expected === 'CHECKPOINT' && actual === 'CHECKPOINT_ROTATING')) {
    return '';
  }
  if (actual === 'PASS') {
    return "That's a Safe House Food/Jamming Pass QR — use it at the Auditorium Desk scanner (/marshal/passes).";
  }
  if (expected === 'PASS') {
    if (actual === 'TAG') {
      return 'Back elimination QR scanned — open MY PASS on /play.';
    }
    if (actual === 'CLAIM') {
      return 'Badge Claim QR scanned — open MY PASS on /play.';
    }
    if (actual === 'CHECKPOINT' || actual === 'CHECKPOINT_ROTATING') {
      return 'Checkpoint QR scanned — open MY PASS on /play.';
    }
    return 'Unrecognized pass QR. Ask the player to open MY PASS on /play.';
  }
  if (actual === 'CHECKPOINT' || actual === 'CHECKPOINT_ROTATING') {
    return "That's an outdoor Checkpoint QR — open CHECK-IN to scan it during a Blackout Wave.";
  }
  if (actual === 'CLAIM') {
    return "That's a Badge Claim QR (front of lanyard) — scan the hidden Target QR inside the flap instead.";
  }
  if (actual === 'TAG') {
    return expected === 'CHECKPOINT'
      ? "That's a player's Target QR — scan an outdoor Checkpoint QR poster instead."
      : "That's a Target Elimination QR — use it inside the ELIMINATE TARGET scanner.";
  }
  return 'Unrecognized QR code. Ensure you are scanning an official BLACKOUT Pravah 2027 code.';
}

export const QR_PRINT_OPTIONS = {
  errorCorrectionLevel: 'H' as const,
  margin: 4,
  color: { dark: '#000000', light: '#FFFFFF' },
};
