import { getAdminDb } from '@/lib/firebase-admin';
import type { PlayerLocationDoc } from '@/types/game';

// ==============================================================================
// BLACKOUT // QUOTA-SAFE LOCATION STORE ABSTRACTION
// Default backend: Firestore (`player_locations/{playerId}`, server-only).
// Structured cleanly so an event with 500+ players can swap to RTDB later
// without rewriting API routes or game logic.
// ==============================================================================

const COLLECTION = 'player_locations';

export const LIVE_LOCATION_PROJECTION_FIELDS = [
  'playerId',
  'lat',
  'lng',
  'accuracyMeters',
  'headingDeg',
  'speedMps',
  'clientTimestampMs',
  'serverUpdatedAtMs',
  'insideZoneIds',
  'insideSafeZoneIds',
  'consecutiveRedZoneHits',
  'firstEnteredRedZoneAtMs',
  'consecutiveSafeHits',
  'lastAccuracyAccepted',
  'lastDistanceJumpMeters',
  'lastSpeedMps',
  'gpsStatus',
  'lastSeenAtMs',
  'gpsHealth',
  'lastClientEvent',
  'pageHiddenAtMs',
  'gpsOffStartedAtMs',
  'gpsOffExpiresAtMs',
  'offlineTimerFrozenRemainingMs',
  'gpsOffTimerFrozenRemainingMs',
  'lastLivenessRecoveredAtMs',
  'lastLivenessRemainingMs',
  'livenessFlapCount',
  'isDemo',
] as const;

export const LIVENESS_PROJECTION_FIELDS = [
  'playerId',
  'serverUpdatedAtMs',
  'lastSeenAtMs',
  'gpsHealth',
  'lastClientEvent',
  'pageHiddenAtMs',
  'gpsOffStartedAtMs',
  'gpsOffExpiresAtMs',
  'offlineTimerFrozenRemainingMs',
  'gpsOffTimerFrozenRemainingMs',
  'lastLivenessRecoveredAtMs',
  'lastLivenessRemainingMs',
  'livenessFlapCount',
  'isDemo',
] as const;

export interface LocationStore {
  upsertPlayerLocation(doc: PlayerLocationDoc): Promise<void>;
  getPlayerLocation(playerId: string): Promise<PlayerLocationDoc | null>;
  getAllLiveLocations(): Promise<PlayerLocationDoc[]>;
  getAllLiveLocationsWithTrails(): Promise<PlayerLocationDoc[]>;
  getAllLivenessDocs(): Promise<Partial<PlayerLocationDoc>[]>;
  deleteLocations(playerIds: string[]): Promise<number>;
  purgeAllLocations(maxBatch?: number): Promise<number>;
}

export const firestoreLocationStore: LocationStore = {
  async upsertPlayerLocation(doc: PlayerLocationDoc): Promise<void> {
    await getAdminDb().collection(COLLECTION).doc(doc.playerId).set(doc);
  },

  async getPlayerLocation(playerId: string): Promise<PlayerLocationDoc | null> {
    const snap = await getAdminDb().collection(COLLECTION).doc(playerId).get();
    if (!snap.exists) return null;
    return snap.data() as PlayerLocationDoc;
  },

  /**
   * Lean projection excluding `replayTrail` & `lastReplaySampleAtMs` so live
   * radar, caster feed, and wave sweeps stay fast and low-egress.
   */
  async getAllLiveLocations(): Promise<PlayerLocationDoc[]> {
    const snap = await getAdminDb()
      .collection(COLLECTION)
      .select(...LIVE_LOCATION_PROJECTION_FIELDS)
      .get();
    return snap.docs.map((d) => d.data() as PlayerLocationDoc);
  },

  /**
   * Minimal projection strictly for `sweepExpiredLiveness()` — excludes coords & `replayTrail`.
   */
  async getAllLivenessDocs(): Promise<Partial<PlayerLocationDoc>[]> {
    const snap = await getAdminDb()
      .collection(COLLECTION)
      .select(...LIVENESS_PROJECTION_FIELDS)
      .get();
    return snap.docs.map((d) => d.data() as Partial<PlayerLocationDoc>);
  },

  /**
   * Full docs INCLUDING `replayTrail` — used solely by `/api/admin/replay/compile`.
   */
  async getAllLiveLocationsWithTrails(): Promise<PlayerLocationDoc[]> {
    const snap = await getAdminDb().collection(COLLECTION).get();
    return snap.docs.map((d) => d.data() as PlayerLocationDoc);
  },

  async deleteLocations(playerIds: string[]): Promise<number> {
    if (playerIds.length === 0) return 0;
    const db = getAdminDb();
    let deleted = 0;
    for (let i = 0; i < playerIds.length; i += 400) {
      const batch = db.batch();
      const chunk = playerIds.slice(i, i + 400);
      for (const id of chunk) {
        batch.delete(db.collection(COLLECTION).doc(id));
      }
      await batch.commit();
      deleted += chunk.length;
    }
    return deleted;
  },

  async purgeAllLocations(maxBatch = 400): Promise<number> {
    const db = getAdminDb();
    let total = 0;
    // Loop in chunks to stay safe inside Firestore batch limits
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection(COLLECTION).limit(maxBatch).get();
      if (snap.empty) break;
      const batch = db.batch();
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      await batch.commit();
      total += snap.size;
      if (snap.size < maxBatch) break;
    }
    return total;
  },
};

export function getLocationStore(): LocationStore {
  return firestoreLocationStore;
}
