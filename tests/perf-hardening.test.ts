import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_KEYS,
  getOrLoadCached,
  invalidateAllConfigCaches,
  invalidateCache,
  peekCacheSize,
  TTL_CONFIG_MS,
  TTL_GAME_STATE_MS,
} from '@/lib/ttl-cache';
import { LIVE_LOCATION_PROJECTION_FIELDS } from '@/lib/location-store';
import { computeGpsBackoffDelayMs } from '@/hooks/usePlayerGps';

const readRepoFile = (rel: string) =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('ttl-cache helper', () => {
  beforeEach(() => {
    invalidateAllConfigCaches();
  });

  it('caches values until TTL expires and reloads cleanly afterward', async () => {
    const loader = vi
      .fn<() => Promise<{ version: number }>>()
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValueOnce({ version: 2 });

    const first = await getOrLoadCached(CACHE_KEYS.GPS_SETTINGS, TTL_CONFIG_MS, loader, 1_000);
    const hit = await getOrLoadCached(CACHE_KEYS.GPS_SETTINGS, TTL_CONFIG_MS, loader, 25_999);
    const miss = await getOrLoadCached(CACHE_KEYS.GPS_SETTINGS, TTL_CONFIG_MS, loader, 26_000);

    expect(first).toEqual({ version: 1 });
    expect(hit).toEqual({ version: 1 });
    expect(miss).toEqual({ version: 2 });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('invalidates single key and all config caches', async () => {
    const loaderA = vi.fn<() => Promise<string>>().mockResolvedValue('a');
    const loaderB = vi.fn<() => Promise<string>>().mockResolvedValue('b');

    await getOrLoadCached(CACHE_KEYS.GEO_ZONES, TTL_CONFIG_MS, loaderA, 1_000);
    await getOrLoadCached(CACHE_KEYS.GAME_STATE, TTL_GAME_STATE_MS, loaderB, 1_000);
    expect(peekCacheSize()).toBe(2);

    invalidateCache(CACHE_KEYS.GEO_ZONES);
    expect(peekCacheSize()).toBe(1);

    await getOrLoadCached(CACHE_KEYS.GEO_ZONES, TTL_CONFIG_MS, loaderA, 1_500);
    await getOrLoadCached(CACHE_KEYS.GAME_STATE, TTL_GAME_STATE_MS, loaderB, 1_500);
    expect(loaderA).toHaveBeenCalledTimes(2);
    expect(loaderB).toHaveBeenCalledTimes(1);

    invalidateAllConfigCaches();
    expect(peekCacheSize()).toBe(0);
  });
});

describe('location-store projection', () => {
  it('excludes heavy replayTrail and lastReplaySampleAtMs from live projection', () => {
    const fields = new Set<string>(LIVE_LOCATION_PROJECTION_FIELDS);
    expect(fields.has('playerId')).toBe(true);
    expect(fields.has('lat')).toBe(true);
    expect(fields.has('lng')).toBe(true);
    expect(fields.has('accuracyMeters')).toBe(true);
    expect(fields.has('serverUpdatedAtMs')).toBe(true);
    expect(fields.has('replayTrail')).toBe(false);
    expect(fields.has('lastReplaySampleAtMs')).toBe(false);
  });

  it('uses full-trail loader strictly in replay compiler route', () => {
    const compileRoute = readRepoFile('src/app/api/admin/replay/compile/route.ts');
    expect(compileRoute).toContain('getAllLiveLocationsWithTrails()');
  });
});

describe('hot-path query & sweep invariants', () => {
  it('eliminates full players_admin scan inside tag-transaction.ts', () => {
    const src = readRepoFile('src/lib/tag-transaction.ts');
    expect(src).not.toContain("tx.get(db.collection('players_admin'))");
    expect(src).toContain(".orderBy('tagsCount', 'desc').limit(10)");
    expect(src).toContain('invalidateCache(CACHE_KEYS.GAME_STATE)');
  });

  it('invokes sweepExpiredYellowZones sequentially inside triggerGlobalRevealAndSweep', () => {
    const src = readRepoFile('src/lib/gps-service.ts');
    const fnStart = src.indexOf('export async function triggerGlobalRevealAndSweep');
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = src.slice(fnStart, fnStart + 1_200);
    expect(fnBody).toContain('TAG_ALLOWED_PHASES.has(gs.phase)');
    expect(fnBody).toContain('await sweepExpiredYellowZones(');
  });

  it('skips duplicate hunter lookup when hunterPlayerId is passed to compliance-service', () => {
    const svc = readRepoFile('src/lib/compliance-service.ts');
    const route = readRepoFile('src/app/api/play/report-badge/route.ts');
    expect(svc).toContain('hunterPlayerId?: string');
    expect(route).toContain('hunterPlayerId: auth.player.playerId');
  });

  it('pauses hidden-tab polling in ComplianceQueueAdmin and Caster console', () => {
    const complianceUi = readRepoFile('src/components/ComplianceQueueAdmin.tsx');
    const castPage = readRepoFile('src/app/admin/cast/page.tsx');
    for (const file of [complianceUi, castPage]) {
      expect(file).toContain("document.visibilityState === 'hidden'");
      expect(file).toContain("addEventListener('visibilitychange'");
      expect(file).toContain("removeEventListener('visibilitychange'");
    }
  });
});

describe('computeGpsBackoffDelayMs', () => {
  it('honors retryAfterSeconds with jitter and caps at 60s base', () => {
    expect(
      computeGpsBackoffDelayMs({ attempt: 0, retryAfterSeconds: 12, randomValue: 0 })
    ).toBe(12_000);
    expect(
      computeGpsBackoffDelayMs({ attempt: 0, retryAfterSeconds: 12, randomValue: 0.5 })
    ).toBe(13_000);
    expect(
      computeGpsBackoffDelayMs({ attempt: 0, retryAfterSeconds: 120, randomValue: 1 })
    ).toBe(62_000);
  });

  it('scales exponentially from 3s and caps at 60s plus 0..2s jitter', () => {
    expect(computeGpsBackoffDelayMs({ attempt: 0, randomValue: 0 })).toBe(3_000);
    expect(computeGpsBackoffDelayMs({ attempt: 1, randomValue: 0 })).toBe(6_000);
    expect(computeGpsBackoffDelayMs({ attempt: 2, randomValue: 0 })).toBe(12_000);
    expect(computeGpsBackoffDelayMs({ attempt: 3, randomValue: 0 })).toBe(24_000);
    expect(computeGpsBackoffDelayMs({ attempt: 4, randomValue: 0 })).toBe(48_000);
    expect(computeGpsBackoffDelayMs({ attempt: 5, randomValue: 0 })).toBe(60_000);
    expect(computeGpsBackoffDelayMs({ attempt: 9, randomValue: 1 })).toBe(62_000);
  });
});
