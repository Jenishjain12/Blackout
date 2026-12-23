import type { GamePhase } from '@/types/game';

// ==============================================================================
// BLACKOUT // PA-SPEAKER SAFE BROADCAST SANITIZER
// Blocks accidental spoilers (BLK-XXX callsigns, decimal distances, or
// identifying phrases like "behind", "wearing", "backpack") before they hit
// `/display` or `public_events`.
// ==============================================================================

export const PREAPPROVED_SAFE_BANNERS: string[] = [
  'Eyes on your backs — keep moving!',
  'Keep A5 back QR flat & clear',
  'Final 5 minutes of open hunt',
  'Respect No-Entry Safe Zones',
];

export interface SanitizeResult {
  allowed: boolean;
  cleanedText: string;
  reason?: string;
}

const MID_GAME_SPOILER_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bBLK-\d+\b/i, reason: 'Callsigns (BLK-XXX) cannot be broadcast mid-game.' },
  { re: /\b\d+\.\d+\s*m\b/i, reason: 'Exact decimal distances are blocked — use coarse bands.' },
  {
    re: /\b(hunting|target is|behind|wearing|shirt|bag|backpack)\b/i,
    reason: 'Avoid identifying hints (behind / wearing / target is / backpack) mid-game.',
  },
];

export function sanitizeCasterBroadcast(
  rawText: string,
  phase: GamePhase
): SanitizeResult {
  const cleaned = rawText
    .replace(/<[^>]*>/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 110);

  if (cleaned.length < 3) {
    return { allowed: false, cleanedText: '', reason: 'Broadcast text is too short.' };
  }

  // In post-game CEREMONY (ENDED), winner names & codes are allowed
  if (phase !== 'ENDED') {
    for (const check of MID_GAME_SPOILER_PATTERNS) {
      if (check.re.test(cleaned)) {
        return { allowed: false, cleanedText: cleaned, reason: check.reason };
      }
    }
  }

  return { allowed: true, cleanedText: cleaned };
}
