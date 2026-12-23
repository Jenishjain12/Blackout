import type { DossierTheme, PlayerDossierPayload } from '@/types/game';

// ==============================================================================
// BLACKOUT // 9:16 CLASSIFIED DOSSIER STORY CARD RENDERER (1080 × 1920 PNG)
// Pure HTML5 Canvas — ZERO external image fetches, ZERO ctx.filter blurs,
// deterministic 70mm film grain, IG/WhatsApp Story safe zones (y: 220–1680).
// ==============================================================================

export const DOSSIER_WIDTH = 1080;
export const DOSSIER_HEIGHT = 1920;

interface ThemePalette {
  bg: string;
  surface: string;
  border: string;
  borderStrong: string;
  text: string;
  secondary: string;
  muted: string;
  accent: string;
  glowRgba: string;
}

const THEMES: Record<DossierTheme, ThemePalette> = {
  OBSIDIAN: {
    bg: '#09090B',
    surface: '#111114',
    border: '#27272A',
    borderStrong: '#3F3F46',
    text: '#F4F4F5',
    secondary: '#A1A1AA',
    muted: '#71717A',
    accent: '#DC2626',
    glowRgba: 'rgba(220, 38, 38, 0.14)',
  },
  ARCHIVE_BW: {
    bg: '#0E0E10',
    surface: '#151518',
    border: '#2E2E32',
    borderStrong: '#52525B',
    text: '#FFFFFF',
    secondary: '#B4B4B8',
    muted: '#71717A',
    accent: '#F4F4F5',
    glowRgba: 'rgba(244, 244, 245, 0.08)',
  },
  TUNGSTEN: {
    bg: '#09090B',
    surface: '#131210',
    border: '#322B22',
    borderStrong: '#574630',
    text: '#F4F4F5',
    secondary: '#C4B5A0',
    muted: '#827768',
    accent: '#D97706',
    glowRgba: 'rgba(217, 119, 6, 0.16)',
  },
};

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure deterministic barcode bar sequence generated solely from `publicCode`.
 * Contains ZERO secret QR payload!
 */
export function generateDeterministicBarcodeBars(
  publicCode: string,
  barCount = 44
): Array<{ width: number; filled: boolean }> {
  const rng = mulberry32(hashSeed(`barcode:${publicCode.toUpperCase()}`));
  const bars: Array<{ width: number; filled: boolean }> = [];
  for (let i = 0; i < barCount; i++) {
    const filled = i % 2 === 0;
    const width = filled
      ? 2 + Math.floor(rng() * 5)
      : 2 + Math.floor(rng() * 4);
    bars.push({ width, filled });
  }
  return bars;
}

function createFilmGrainCanvas(seedStr: string): HTMLCanvasElement {
  const size = 128;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const gctx = off.getContext('2d');
  if (!gctx) return off;

  const img = gctx.createImageData(size, size);
  const rng = mulberry32(hashSeed(`grain:${seedStr}`));
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(rng() * 255);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 11; // ~4.3% subtle film stock opacity
  }
  gctx.putImageData(img, 0, 0);
  return off;
}

function drawEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  badgeId: string,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;

  if (badgeId === 'THE_GHOST' || badgeId === 'PHANTOM') {
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.stroke();
  } else if (badgeId === 'CHAMPION' || badgeId === 'TOP_HUNTER') {
    ctx.beginPath();
    ctx.moveTo(cx, cy - 26);
    ctx.lineTo(cx + 24, cy);
    ctx.lineTo(cx, cy + 26);
    ctx.lineTo(cx - 24, cy);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.fill();
  } else if (badgeId === 'APEX_STRIKE' || badgeId === 'CLOSEST_CALL') {
    ctx.beginPath();
    ctx.moveTo(cx, cy - 24);
    ctx.lineTo(cx + 24, cy + 18);
    ctx.lineTo(cx - 24, cy + 18);
    ctx.closePath();
    ctx.stroke();
  } else {
    // Sleek geometric chevron
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy - 6);
    ctx.lineTo(cx, cy - 22);
    ctx.lineTo(cx + 22, cy - 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy + 12);
    ctx.lineTo(cx, cy - 4);
    ctx.lineTo(cx + 22, cy + 12);
    ctx.stroke();
  }
  ctx.restore();
}

export async function renderStoryDossierCanvas(
  canvas: HTMLCanvasElement,
  dossier: PlayerDossierPayload,
  options: { theme: DossierTheme; showName: boolean }
): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  canvas.width = DOSSIER_WIDTH;
  canvas.height = DOSSIER_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const pal = THEMES[options.theme] ?? THEMES.OBSIDIAN;
  const monoFont = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
  const sansFont = '"Space Grotesk", "Inter", system-ui, -apple-system, sans-serif';

  // 1. Matte obsidian base
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, DOSSIER_WIDTH, DOSSIER_HEIGHT);

  // 2. Layered radial ambient glow (no ctx.filter blur — iOS Safari safe!)
  const grad = ctx.createRadialGradient(540, 620, 40, 540, 620, 680);
  grad.addColorStop(0, pal.glowRgba);
  grad.addColorStop(1, 'rgba(9, 9, 11, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, DOSSIER_WIDTH, DOSSIER_HEIGHT);

  // 3. Subtle concentric tactical radar sweep arcs (3–6% opacity)
  ctx.save();
  ctx.strokeStyle = pal.text;
  ctx.globalAlpha = 0.045;
  ctx.lineWidth = 1.5;
  for (const r of [180, 300, 420, 560, 720]) {
    ctx.beginPath();
    ctx.arc(540, 660, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Deterministic 70mm film grain overlay
  const grainCanvas = createFilmGrainCanvas(dossier.publicCode);
  const pattern = ctx.createPattern(grainCanvas, 'repeat');
  if (pattern) {
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, DOSSIER_WIDTH, DOSSIER_HEIGHT);
  }

  // 5. Outer 1px hairline frame inset 48px + corner crosshair ticks (+)
  const inset = 48;
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(inset, inset, DOSSIER_WIDTH - inset * 2, DOSSIER_HEIGHT - inset * 2);

  const corners = [
    [inset, inset],
    [DOSSIER_WIDTH - inset, inset],
    [inset, DOSSIER_HEIGHT - inset],
    [DOSSIER_WIDTH - inset, DOSSIER_HEIGHT - inset],
  ];
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 2;
  for (const [cx, cy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx - 12, cy);
    ctx.lineTo(cx + 12, cy);
    ctx.moveTo(cx, cy - 12);
    ctx.lineTo(cx, cy + 12);
    ctx.stroke();
  }

  // Safe content bounds: x = 76..1004 (width 928), y = 220..1680
  const left = 76;
  const right = 1004;
  const contentW = right - left;

  // 6. Top Classification Band (y ≈ 255)
  ctx.font = `600 21px ${monoFont}`;
  ctx.fillStyle = pal.secondary;
  ctx.textAlign = 'left';
  ctx.fillText((dossier.storyEventLabel || 'PRAVAH 2027 • SKIT JAIPUR').toUpperCase(), left, 266);

  const chipText =
    dossier.status === 'CHAMPION'
      ? 'CHAMPION'
      : dossier.status === 'ELIMINATED' || dossier.status === 'DISQUALIFIED'
        ? 'SIGNAL LOST'
        : 'DECLASSIFIED';
  ctx.font = `700 18px ${monoFont}`;
  const chipW = ctx.measureText(chipText).width + 36;
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(right - chipW, 238, chipW, 38);
  ctx.fillStyle = pal.accent;
  ctx.textAlign = 'center';
  ctx.fillText(chipText, right - chipW / 2, 263);

  // Hairline rule
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(left, 310);
  ctx.lineTo(right, 310);
  ctx.stroke();

  // 7. Hero Wordmark Block (y ≈ 350–640)
  ctx.textAlign = 'center';
  ctx.fillStyle = pal.text;
  ctx.font = `700 112px ${sansFont}`;
  ctx.fillText('BLACKOUT', 540, 452);

  // Callsign bracket plaque
  const callsignStr = `[  ${dossier.publicCode}  ]`;
  ctx.font = `700 44px ${monoFont}`;
  ctx.fillStyle = pal.accent;
  ctx.fillText(callsignStr, 540, 532);

  // Optional player name (auto-shrinks safely so long names never overflow)
  if (options.showName) {
    let fontSize = 38;
    const upperName = dossier.displayName.toUpperCase();
    ctx.font = `600 ${fontSize}px ${sansFont}`;
    while (ctx.measureText(upperName).width > contentW - 40 && fontSize > 22) {
      fontSize -= 2;
      ctx.font = `600 ${fontSize}px ${sansFont}`;
    }
    ctx.fillStyle = pal.text;
    ctx.fillText(upperName, 540, 606);
  }
  ctx.font = `500 22px ${monoFont}`;
  ctx.fillStyle = pal.secondary;
  ctx.fillText(`${dossier.branch} • ${dossier.year} YEAR`.toUpperCase(), 540, options.showName ? 648 : 602);

  // 8. Primary Badge / Award Ribbon (y ≈ 718–854)
  ctx.fillStyle = pal.surface;
  ctx.fillRect(left, 718, contentW, 138);
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(left, 718, contentW, 138);

  drawEmblem(ctx, left + 76, 787, dossier.primaryBadge.id, pal.accent);
  ctx.textAlign = 'left';
  ctx.font = `600 17px ${monoFont}`;
  ctx.fillStyle = pal.muted;
  ctx.fillText('DESIGNATION', left + 132, 766);
  ctx.font = `700 46px ${sansFont}`;
  ctx.fillStyle = pal.text;
  ctx.fillText(dossier.primaryBadge.label, left + 132, 822);

  // 9. Core 2×2 Telemetry Grid (y ≈ 916–1276)
  const gridTop = 916;
  const gap = 18;
  const cellW = (contentW - gap) / 2;
  const cellH = 168;
  const cells = [
    {
      label: 'FINAL RANK',
      value: dossier.finalRank ? `#${String(dossier.finalRank).padStart(2, '0')} / ${dossier.totalPlayers}` : `— / ${dossier.totalPlayers}`,
    },
    { label: 'SURVIVAL', value: dossier.survivalDurationFormatted },
    { label: 'VERIFIED TAGS', value: String(dossier.tagsCount).padStart(2, '0') },
    { label: 'DISTANCE', value: dossier.distanceKmFormatted },
  ];

  cells.forEach((cell, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = left + col * (cellW + gap);
    const y = gridTop + row * (cellH + gap);

    ctx.fillStyle = pal.surface;
    ctx.fillRect(x, y, cellW, cellH);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, y, cellW, cellH);

    ctx.textAlign = 'left';
    ctx.font = `600 18px ${monoFont}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText(cell.label, x + 28, y + 48);

    ctx.font = `700 54px ${monoFont}`;
    ctx.fillStyle = pal.text;
    ctx.fillText(cell.value, x + 28, y + 124);
  });

  // 10. Secondary 3-Column Micro-Telemetry Strip (y ≈ 1316–1424)
  ctx.fillStyle = pal.surface;
  ctx.fillRect(left, 1316, contentW, 108);
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(left, 1316, contentW, 108);

  const subColW = contentW / 3;
  const subStats = [
    { label: 'WAVES SURVIVED', value: String(dossier.wavesSurvived).padStart(2, '0') },
    { label: 'CLOSEST CALL', value: dossier.closestCallMetersFormatted ?? '—' },
    { label: 'APEX STRIKE', value: dossier.fastestWaveStrikeSecondsFormatted ?? '—' },
  ];
  subStats.forEach((s, i) => {
    const sx = left + i * subColW;
    if (i > 0) {
      ctx.beginPath();
      ctx.moveTo(sx, 1336);
      ctx.lineTo(sx, 1404);
      ctx.strokeStyle = pal.border;
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.font = `600 15px ${monoFont}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText(s.label, sx + subColW / 2, 1356);
    ctx.font = `700 32px ${monoFont}`;
    ctx.fillStyle = pal.text;
    ctx.fillText(s.value, sx + subColW / 2, 1398);
  });

  // 11. Post-Game Elimination Stamp (y ≈ 1474–1530)
  if (dossier.eliminatedByLabel) {
    ctx.textAlign = 'center';
    ctx.font = `600 22px ${monoFont}`;
    ctx.fillStyle = dossier.status === 'CHAMPION' ? pal.accent : pal.secondary;
    ctx.fillText(dossier.eliminatedByLabel, 540, 1504);
  }

  // 12. Bottom Serial Footer inside IG Safe Zone (y ≈ 1580–1665)
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(left, 1564);
  ctx.lineTo(right, 1564);
  ctx.stroke();

  const bars = generateDeterministicBarcodeBars(dossier.publicCode);
  let bx = left;
  for (const bar of bars) {
    if (bar.filled) {
      ctx.fillStyle = pal.text;
      ctx.fillRect(bx, 1594, bar.width, 52);
    }
    bx += bar.width;
  }

  ctx.textAlign = 'right';
  ctx.font = `600 20px ${monoFont}`;
  ctx.fillStyle = pal.text;
  ctx.fillText('FIELD RECORD // 2027', right, 1618);
  if (dossier.storyHandleText.trim()) {
    ctx.font = `500 19px ${monoFont}`;
    ctx.fillStyle = pal.secondary;
    ctx.fillText(dossier.storyHandleText.trim(), right, 1648);
  }
}
