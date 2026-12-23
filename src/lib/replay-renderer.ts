import { haversineMeters } from '@/lib/geo-math';
import {
  TRAIL_FLAG_RESTRICTED,
  TRAIL_FLAG_WAVE_ACTIVE,
} from '@/lib/replay-compiler';
import {
  interpolateTrackAt,
  playbackToRealSec,
  type ReplayTimeline,
} from '@/lib/replay-timeline';
import type {
  GeoBbox,
  ReplayCameraMode,
  ReplayFullPayload,
} from '@/types/game';

// ==============================================================================
// BLACKOUT // 60FPS CINEMATIC HTML5 CANVAS REPLAY RENDERER
// Oppenheimer × Leica Tactical Cinema at both 16:9 (1920×1080) & 9:16 (1080×1920).
// ZERO ctx.filter blurs (iOS Safari safe!) — layered radial gradients + grain.
// ==============================================================================

export interface ReplayRenderOptions {
  aspect: '16:9' | '9:16';
  cameraMode: ReplayCameraMode;
  useMapTiles: boolean;
  tileOpacity?: number;
}

export interface CameraState {
  cxLat: number;
  cxLng: number;
  spanLat: number;
  spanLng: number;
}

export class ReplayRenderer {
  private grainCanvas: HTMLCanvasElement | null = null;
  private tileCache = new Map<string, HTMLImageElement | HTMLCanvasElement | 'ERR'>();
  private cam: CameraState | null = null;

  private ensureGrain(): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    if (this.grainCanvas) return this.grainCanvas;
    const off = document.createElement('canvas');
    off.width = 128;
    off.height = 128;
    const g = off.getContext('2d');
    if (!g) return null;
    const img = g.createImageData(128, 128);
    let seed = 13379001;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const v = (seed >>> 24) & 0xff;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 10; // ~3.9% subtle 70mm grain
    }
    g.putImageData(img, 0, 0);
    this.grainCanvas = off;
    return off;
  }

  public resetCamera(): void {
    this.cam = null;
  }

  private getTile(z: number, x: number, y: number): HTMLImageElement | HTMLCanvasElement | null {
    const key = `${z}/${x}/${y}`;
    const existing = this.tileCache.get(key);
    if (existing === 'ERR') return null;
    if (typeof Image === 'undefined') return null;
    if (existing) {
      if (existing instanceof HTMLCanvasElement) {
        return existing;
      }
      return existing.complete && existing.naturalWidth > 0 ? existing : null;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      // Dark-desaturate Esri satellite tile once on offscreen canvas (cross-browser incl. iOS Safari)
      try {
        const off = document.createElement('canvas');
        off.width = img.naturalWidth || 256;
        off.height = img.naturalHeight || 256;
        const g = off.getContext('2d');
        if (g) {
          g.drawImage(img, 0, 0);
          const pixels = g.getImageData(0, 0, off.width, off.height);
          const d = pixels.data;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            d[i] = Math.min(255, (d[i] * 0.25 + lum * 0.75) * 0.52);
            d[i + 1] = Math.min(255, (d[i + 1] * 0.25 + lum * 0.75) * 0.52);
            d[i + 2] = Math.min(255, (d[i + 2] * 0.25 + lum * 0.75) * 0.56);
          }
          g.putImageData(pixels, 0, 0);
          this.tileCache.set(key, off);
          return;
        }
      } catch {
        // Fallback to raw image if canvas read fails
      }
      this.tileCache.set(key, img);
    };
    img.onerror = () => {
      this.tileCache.set(key, 'ERR');
    };
    // Note Esri ArcGIS Online tile order is /{z}/{y}/{x} (y before x!)
    img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    this.tileCache.set(key, img);
    return null;
  }

  private computeTargetCamera(
    bounds: GeoBbox,
    width: number,
    height: number,
    payload: ReplayFullPayload,
    realSec: number,
    cameraMode: ReplayCameraMode,
    summaryByEphem: Map<string, ReplayFullPayload['meta']['playersSummary'][0]>
  ): CameraState {
    const baseCxLat = (bounds.minLat + bounds.maxLat) / 2;
    const baseCxLng = (bounds.minLng + bounds.maxLng) / 2;
    const baseSpanLat = Math.max(0.001, bounds.maxLat - bounds.minLat);
    const baseSpanLng = Math.max(0.001, bounds.maxLng - bounds.minLng);

    const cosLat = Math.cos((baseCxLat * Math.PI) / 180) || 1;
    const canvasAspect = width / height;
    const worldAspect = (baseSpanLng * cosLat) / baseSpanLat;

    let spanLat = baseSpanLat;
    let spanLng = baseSpanLng;
    if (worldAspect > canvasAspect) {
      spanLat = (baseSpanLng * cosLat) / canvasAspect;
    } else {
      spanLng = (baseSpanLat * canvasAspect) / cosLat;
    }

    if (cameraMode === 'LOCKED_CAMPUS') {
      return { cxLat: baseCxLat, cxLng: baseCxLng, spanLat, spanLng };
    }

    // AUTO_DIRECTOR: tighten smoothly onto FINALE_1V1 survivors!
    const finaleMark = payload.meta.phaseMarks.find((m) => m.phase === 'FINALE_1V1');
    if (finaleMark && realSec >= finaleMark.offsetSec && realSec < payload.meta.realDurationSec) {
      const alivePts: Array<{ lat: number; lng: number }> = [];
      for (const tr of payload.tracks) {
        const ps = summaryByEphem.get(tr.ephemId);
        const pos = interpolateTrackAt(tr.points, realSec, ps?.eliminatedAtSec);
        if (pos && !pos.eliminated) alivePts.push({ lat: pos.lat, lng: pos.lng });
      }
      if (alivePts.length === 2) {
        const midLat = (alivePts[0].lat + alivePts[1].lat) / 2;
        const midLng = (alivePts[0].lng + alivePts[1].lng) / 2;
        const sep = Math.max(
          0.0007,
          Math.abs(alivePts[0].lat - alivePts[1].lat) * 2.8,
          Math.abs(alivePts[0].lng - alivePts[1].lng) * 2.2
        );
        const zoomSpanLat = Math.min(spanLat * 0.65, Math.max(spanLat * 0.35, sep));
        const zoomSpanLng = (zoomSpanLat * canvasAspect) / cosLat;
        return { cxLat: midLat, cxLng: midLng, spanLat: zoomSpanLat, spanLng: zoomSpanLng };
      }
    }

    const shrinking = payload.meta.phaseMarks.find((m) => m.phase === 'SHRINKING_ZONE');
    if (shrinking && realSec >= shrinking.offsetSec) {
      return {
        cxLat: baseCxLat,
        cxLng: baseCxLng,
        spanLat: spanLat * 0.85,
        spanLng: spanLng * 0.85,
      };
    }

    return { cxLat: baseCxLat, cxLng: baseCxLng, spanLat, spanLng };
  }

  public renderFrame(
    ctx: CanvasRenderingContext2D,
    payload: ReplayFullPayload,
    timeline: ReplayTimeline,
    playSec: number,
    options: ReplayRenderOptions
  ): void {
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    const isVert = options.aspect === '9:16';
    const realSec = playbackToRealSec(timeline, playSec);
    const inFreeze =
      timeline.mode === 'CINEMATIC_60S' && playSec >= timeline.freezeStartPlaySec;

    const mono = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
    const sans = '"Space Grotesk", "Inter", system-ui, sans-serif';

    const summaryByEphem = new Map(
      payload.meta.playersSummary.map((p) => [p.ephemId, p])
    );

    // Camera damping / lerp
    const targetCam = this.computeTargetCamera(
      payload.meta.bounds,
      w,
      h,
      payload,
      realSec,
      options.cameraMode,
      summaryByEphem
    );
    if (!this.cam) {
      this.cam = { ...targetCam };
    } else {
      const k = 0.08;
      this.cam.cxLat += (targetCam.cxLat - this.cam.cxLat) * k;
      this.cam.cxLng += (targetCam.cxLng - this.cam.cxLng) * k;
      this.cam.spanLat += (targetCam.spanLat - this.cam.spanLat) * k;
      this.cam.spanLng += (targetCam.spanLng - this.cam.spanLng) * k;
    }

    const cam = this.cam;
    const project = (lat: number, lng: number) => ({
      x: ((lng - (cam.cxLng - cam.spanLng / 2)) / cam.spanLng) * w,
      y: ((cam.cxLat + cam.spanLat / 2 - lat) / cam.spanLat) * h,
    });

    // 1. Matte Obsidian base
    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, w, h);

    // 2. Free Esri World Imagery background tiles (dark monochrome tint; CORS-safe grid fallback)
    if (options.useMapTiles) {
      const z = 17;
      const n = Math.pow(2, z);
      const lngToTile = (lng: number) => ((lng + 180) / 360) * n;
      const latToTile = (lat: number) => {
        const rad = (lat * Math.PI) / 180;
        return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
      };
      const x0 = Math.floor(lngToTile(cam.cxLng - cam.spanLng / 2));
      const x1 = Math.floor(lngToTile(cam.cxLng + cam.spanLng / 2));
      const y0 = Math.floor(latToTile(cam.cxLat + cam.spanLat / 2));
      const y1 = Math.floor(latToTile(cam.cxLat - cam.spanLat / 2));
      const tileToLng = (tx: number) => (tx / n) * 360 - 180;
      const tileToLat = (ty: number) =>
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;

      ctx.save();
      ctx.globalAlpha = options.tileOpacity ?? 0.35;
      for (let tx = x0; tx <= x1; tx++) {
        for (let ty = y0; ty <= y1; ty++) {
          const tile = this.getTile(z, tx, ty);
          if (!tile) continue;
          const p0 = project(tileToLat(ty), tileToLng(tx));
          const p1 = project(tileToLat(ty + 1), tileToLng(tx + 1));
          try {
            ctx.drawImage(tile, p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
          } catch {
            // Skip any broken tile cleanly
          }
        }
      }
      ctx.restore();
    }

    // 3. Procedural monochrome tactical coordinate grid
    ctx.save();
    ctx.strokeStyle = 'rgba(244, 244, 245, 0.05)';
    ctx.lineWidth = 1;
    const gridSteps = isVert ? 10 : 16;
    for (let i = 1; i < gridSteps; i++) {
      const gx = (w / gridSteps) * i;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let i = 1; i < 10; i++) {
      const gy = (h / 10) * i;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }
    ctx.restore();

    // Active wave detection
    const activeWave = payload.meta.waves.find(
      (wv) => realSec >= wv.startOffsetSec && realSec <= wv.endOffsetSec
    );

    // Subtle radar sweep ring during active Blackout Wave
    if (activeWave && !inFreeze) {
      const waveFrac =
        ((realSec - activeWave.startOffsetSec) /
          Math.max(1, activeWave.endOffsetSec - activeWave.startOffsetSec)) %
        1;
      const centerPx = project(payload.meta.campusCenter.lat, payload.meta.campusCenter.lng);
      const maxR = Math.hypot(w, h) * 0.55;
      ctx.save();
      ctx.strokeStyle = `rgba(217, 119, 6, ${0.42 * (1 - waveFrac)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(centerPx.x, centerPx.y, maxR * waveFrac, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Campus Zone Polygons
    ctx.save();
    ctx.globalAlpha = inFreeze ? 0.3 : 1;
    for (const zone of payload.meta.zones) {
      if (zone.polygon.length < 3) continue;
      ctx.beginPath();
      zone.polygon.forEach((p, idx) => {
        const pt = project(p.lat, p.lng);
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.closePath();

      if (zone.type === 'RED_ZONE') {
        ctx.fillStyle = 'rgba(220, 38, 38, 0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
      } else if (zone.type === 'SAFE_ZONE') {
        const isNoEntry = zone.effectiveEnforcement !== 'NON_TAG_ONLY';
        ctx.fillStyle = isNoEntry
          ? 'rgba(220, 38, 38, 0.11)'
          : 'rgba(16, 185, 129, 0.08)';
        ctx.fill();
        ctx.strokeStyle = isNoEntry
          ? 'rgba(217, 119, 6, 0.7)'
          : 'rgba(16, 185, 129, 0.6)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(244, 244, 245, 0.45)';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 6]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.restore();

    // 5. Dynamic Ghost Trails + Live Dots
    const trailWindowSec = 260;
    const aliveNow: Array<{
      ephemId: string;
      lat: number;
      lng: number;
      x: number;
      y: number;
    }> = [];

    ctx.save();
    ctx.globalAlpha = inFreeze ? 0.25 : 1;

    for (const tr of payload.tracks) {
      const ps = summaryByEphem.get(tr.ephemId);
      const elimSec = ps?.eliminatedAtSec;
      const trailEndSec = elimSec !== undefined ? Math.min(realSec, elimSec) : realSec;
      const trailStartSec = Math.max(0, trailEndSec - trailWindowSec);

      // Draw tapered trail segments
      for (let i = 1; i < tr.points.length; i++) {
        const a = tr.points[i - 1];
        const b = tr.points[i];
        if (b[0] < trailStartSec) continue;
        if (a[0] > trailEndSec) break;
        if (b[0] - a[0] > 180) continue; // Skip gap teleports!

        const pa = project(a[1] / 1e5, a[2] / 1e5);
        const pb = project(b[1] / 1e5, b[2] / 1e5);
        const ageFrac = Math.max(0, Math.min(1, (b[0] - trailStartSec) / trailWindowSec));
        const inWave = (b[3] & TRAIL_FLAG_WAVE_ACTIVE) !== 0 || Boolean(activeWave);

        ctx.strokeStyle = inWave
          ? `rgba(217, 119, 6, ${0.55 * ageFrac})`
          : `rgba(244, 244, 245, ${0.42 * ageFrac})`;
        ctx.lineWidth = Math.max(1, 3.2 * ageFrac);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      const pos = interpolateTrackAt(tr.points, realSec, elimSec);
      if (!pos) continue;
      const px = project(pos.lat, pos.lng);

      if (pos.eliminated) {
        // Subtle fading crimson X marker at elimination spot
        const fade = Math.max(0.15, 1 - (realSec - (elimSec ?? realSec)) / 1800);
        ctx.save();
        ctx.strokeStyle = `rgba(239, 68, 68, ${fade})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(px.x - 6, px.y - 6);
        ctx.lineTo(px.x + 6, px.y + 6);
        ctx.moveTo(px.x + 6, px.y - 6);
        ctx.lineTo(px.x - 6, px.y + 6);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      aliveNow.push({ ephemId: tr.ephemId, lat: pos.lat, lng: pos.lng, x: px.x, y: px.y });

      const isRestricted = (pos.flags & TRAIL_FLAG_RESTRICTED) !== 0;
      const glowColor = isRestricted
        ? 'rgba(239, 68, 68, 0.35)'
        : activeWave
          ? 'rgba(217, 119, 6, 0.32)'
          : 'rgba(244, 244, 245, 0.24)';

      // Radial glow (no ctx.filter!)
      const rg = ctx.createRadialGradient(px.x, px.y, 1, px.x, px.y, pos.isGap ? 14 : 20);
      rg.addColorStop(0, glowColor);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(px.x, px.y, pos.isGap ? 14 : 20, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isRestricted ? '#EF4444' : pos.isGap ? '#71717A' : '#F4F4F5';
      ctx.beginPath();
      ctx.arc(px.x, px.y, isRestricted ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. FINALE_1V1 tension reticle + distance readout
    if (aliveNow.length === 2 && !inFreeze) {
      const [a, b] = aliveNow;
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.75)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const f of [a, b]) {
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(f.x, f.y, 18, 0, Math.PI * 2);
        ctx.stroke();
      }
      const dist = Math.round(haversineMeters(a, b));
      ctx.font = `700 ${isVert ? 20 : 18}px ${mono}`;
      ctx.fillStyle = '#EF4444';
      ctx.textAlign = 'center';
      ctx.fillText(`${dist}M APART`, (a.x + b.x) / 2, (a.y + b.y) / 2 - 14);
    }

    // 7. Impact Shockwaves (within recent 240s real window)
    let latestEventLabel = '';
    for (const ev of payload.meta.events) {
      if (ev.offsetSec > realSec) break;
      const age = realSec - ev.offsetSec;
      if (ev.type === 'TAG' || ev.type === 'SAFE_ZONE_OUT' || ev.type === 'RED_ZONE_OUT') {
        const who =
          ev.primaryName && ev.secondaryName
            ? `${ev.primaryName} ✕ ${ev.secondaryName}`
            : ev.primaryCode && ev.secondaryCode
              ? `${ev.primaryCode} ✕ ${ev.secondaryCode}`
              : ev.type === 'SAFE_ZONE_OUT'
                ? 'ZONE OUT'
                : 'ELIMINATION';
        latestEventLabel = who;
        if (age <= 180 && ev.latE5 !== undefined && ev.lngE5 !== undefined) {
          const frac = age / 180;
          const p = project(ev.latE5 / 1e5, ev.lngE5 / 1e5);
          ctx.strokeStyle = `rgba(220, 38, 38, ${(1 - frac) * 0.9})`;
          ctx.lineWidth = 3 * (1 - frac) + 1;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 12 + frac * 68, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (ev.type === 'WAVE_START' && age <= 180) {
        latestEventLabel = `BLACKOUT WAVE #${ev.waveNumber ?? ''} ACTIVE`;
      }
    }
    ctx.restore();

    // 8. 70mm Film Grain
    const grain = this.ensureGrain();
    if (grain) {
      const pat = ctx.createPattern(grain, 'repeat');
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, w, h);
      }
    }

    // 9. Minimalist Film HUD (IG safe zone aware for 9:16)
    const padX = isVert ? 68 : 64;
    const topY = isVert ? 230 : 68;
    const botY = isVert ? h - 250 : h - 56;

    // Top-left wordmark & phase pill
    ctx.textAlign = 'left';
    ctx.fillStyle = '#F4F4F5';
    ctx.font = `700 ${isVert ? 48 : 42}px ${sans}`;
    ctx.fillText('BLACKOUT', padX, topY);
    ctx.font = `600 ${isVert ? 18 : 15}px ${mono}`;
    ctx.fillStyle = '#A1A1AA';
    ctx.fillText(payload.meta.eventLabel.toUpperCase(), padX, topY + 28);

    const currentPhase = activeWave
      ? `WAVE #${activeWave.waveNumber} ACTIVE`
      : [...payload.meta.phaseMarks]
          .reverse()
          .find((m) => m.offsetSec <= realSec)
          ?.phase.replace('_', ' ') ?? 'OPEN HUNT';
    ctx.fillStyle = activeWave ? '#D97706' : currentPhase === 'FINALE 1V1' ? '#EF4444' : '#10B981';
    ctx.font = `700 ${isVert ? 20 : 16}px ${mono}`;
    ctx.fillText(`● ${currentPhase}`, padX, topY + 58);

    // Top-right Match Clock & Alive Count
    const simTimeMs = payload.meta.gameStartMs + realSec * 1000;
    const d = new Date(simTimeMs);
    const clockStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#F4F4F5';
    ctx.font = `700 ${isVert ? 46 : 42}px ${mono}`;
    ctx.fillText(clockStr, w - padX, topY);
    ctx.font = `600 ${isVert ? 22 : 18}px ${mono}`;
    ctx.fillStyle = '#A1A1AA';
    ctx.fillText(`ALIVE: ${String(aliveNow.length).padStart(2, '0')}`, w - padX, topY + 32);

    // Bottom Callout + Hairline Timeline
    if (latestEventLabel && !inFreeze) {
      ctx.textAlign = 'left';
      ctx.font = `600 ${isVert ? 20 : 16}px ${mono}`;
      ctx.fillStyle = '#F4F4F5';
      ctx.fillText(latestEventLabel, padX, botY - 26);
    }

    const barW = w - padX * 2;
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(padX, botY, barW, 3);
    ctx.fillStyle = activeWave ? '#D97706' : '#DC2626';
    ctx.fillRect(padX, botY, barW * Math.min(1, playSec / timeline.totalPlaybackSec), 3);

    // Event ticks on timeline
    for (const ev of payload.meta.events) {
      if (ev.type !== 'TAG' && ev.type !== 'SAFE_ZONE_OUT' && ev.type !== 'WAVE_START') continue;
      const frac = Math.min(1, ev.offsetSec / Math.max(1, payload.meta.realDurationSec));
      ctx.fillStyle = ev.type === 'WAVE_START' ? '#D97706' : '#EF4444';
      ctx.fillRect(padX + barW * frac, botY - 5, 2, 13);
    }

    // 10. Final 4s Champion / Top Hunter Freeze-Frame Plaque
    if (inFreeze) {
      const boxW = Math.min(w - padX * 2, isVert ? 860 : 760);
      const boxH = isVert ? 420 : 320;
      const bx = (w - boxW) / 2;
      const by = (h - boxH) / 2;

      ctx.fillStyle = 'rgba(17, 17, 20, 0.94)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeStyle = '#DC2626';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.textAlign = 'center';
      ctx.font = `600 18px ${mono}`;
      ctx.fillStyle = '#D97706';
      ctx.fillText('MATCH CONCLUDED // CHAMPION', w / 2, by + 62);

      const champ = payload.meta.winners.champion;
      const champLabel = champ?.displayName || champ?.publicCode || 'LAST STANDING';
      ctx.font = `700 ${isVert ? 58 : 54}px ${sans}`;
      ctx.fillStyle = '#F4F4F5';
      ctx.fillText(champLabel.toUpperCase(), w / 2, by + 138);

      ctx.font = `600 22px ${mono}`;
      ctx.fillStyle = '#A1A1AA';
      ctx.fillText(
        `${champ?.publicCode ? champ.publicCode + ' • ' : ''}${champ?.tagsCount ?? 0} VERIFIED TAGS`,
        w / 2,
        by + 182
      );

      const th = payload.meta.winners.topHunter;
      if (th) {
        ctx.strokeStyle = '#27272A';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(bx + 60, by + 216);
        ctx.lineTo(bx + boxW - 60, by + 216);
        ctx.stroke();

        ctx.font = `600 16px ${mono}`;
        ctx.fillStyle = '#71717A';
        ctx.fillText('TOP HUNTER', w / 2, by + 252);
        ctx.font = `700 28px ${mono}`;
        ctx.fillStyle = '#F4F4F5';
        ctx.fillText(
          `${th.displayName || th.publicCode || 'TOP HUNTER'} (${th.tagsCount} TAGS)`,
          w / 2,
          by + 290
        );
      }
    }
  }
}
