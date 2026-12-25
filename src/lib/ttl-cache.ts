// ==============================================================================
// BLACKOUT // MODULE-LEVEL SHORT-TTL CONFIG CACHE (SERVERLESS WARM INSTANCES)
// Cuts ~75% of static config reads (`gps_settings`, `geo_zones`, `sectors`).
// Note: Multiple warm Vercel serverless instances may lag up to `ttlMs` (<=25s)
// on rare Admin config edits. Never use for transactional mutations!
// ==============================================================================

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

const cacheStore = new Map<string, CacheEntry<unknown>>();

export const CACHE_KEYS = {
  GPS_SETTINGS: 'gps_settings:current',
  GEO_ZONES: 'geo_zones:all',
  SECTORS: 'sectors:all',
  GAME_STATE: 'game_state:current',
} as const;

export const TTL_CONFIG_MS = 25_000; // 25s for gps_settings, geo_zones, sectors
export const TTL_GAME_STATE_MS = 5_000; // 5s strictly for read-only non-tx checks

export async function getOrLoadCached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  nowMs: number = Date.now()
): Promise<T> {
  const existing = cacheStore.get(key) as CacheEntry<T> | undefined;
  if (existing && nowMs < existing.expiresAtMs) {
    return existing.value;
  }
  const value = await loader();
  cacheStore.set(key, {
    value,
    expiresAtMs: nowMs + Math.max(0, ttlMs),
  });
  return value;
}

export function invalidateCache(key: string): void {
  cacheStore.delete(key);
}

export function invalidateAllConfigCaches(): void {
  cacheStore.clear();
}

export function peekCacheSize(): number {
  return cacheStore.size;
}
