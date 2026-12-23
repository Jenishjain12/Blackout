'use client';

import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  getClientAuth,
  getClientDb,
  isFirebaseClientConfigured,
} from '@/lib/firebase-client';
import { GAME_STATE_DOC_ID } from '@/lib/constants';
import type {
  GameStatePublic,
  GeoZoneDoc,
  PlayerPrivateDoc,
  PublicEventDoc,
  SectorDoc,
} from '@/types/game';

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);
  return online;
}

export function useAuthUser(): { user: User | null; loading: boolean } {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const auth = getClientAuth();
    if (!auth) {
      setLoading(false);
      return;
    }
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setLoading(false);
    });
    return () => unsub();
  }, []);

  return { user, loading };
}

export function usePublicGameStream(eventLimit = 30): {
  gameState: GameStatePublic | null;
  sectors: SectorDoc[];
  geoZones: GeoZoneDoc[];
  events: PublicEventDoc[];
  connected: boolean;
  configured: boolean;
  error: string | null;
} {
  const [gameState, setGameState] = useState<GameStatePublic | null>(null);
  const [sectors, setSectors] = useState<SectorDoc[]>([]);
  const [geoZones, setGeoZones] = useState<GeoZoneDoc[]>([]);
  const [events, setEvents] = useState<PublicEventDoc[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = isFirebaseClientConfigured();

  useEffect(() => {
    const db = getClientDb();
    if (!db) {
      setError('Firebase environment variables are not configured yet.');
      return;
    }

    const unsubState = onSnapshot(
      doc(db, 'game_state', GAME_STATE_DOC_ID),
      { includeMetadataChanges: true },
      (snap) => {
        setConnected(!snap.metadata.fromCache || snap.exists());
        if (snap.exists()) {
          setGameState(snap.data() as GameStatePublic);
        }
      },
      (err) => {
        console.error('[usePublicGameStream:game_state]', err);
        setConnected(false);
        setError('Reconnecting to live game telemetry...');
      }
    );

    const unsubSectors = onSnapshot(
      query(collection(db, 'sectors'), orderBy('order', 'asc')),
      (snap) => {
        setSectors(snap.docs.map((d) => d.data() as SectorDoc));
      },
      (err) => {
        console.error('[usePublicGameStream:sectors]', err);
      }
    );

    const unsubEvents = onSnapshot(
      query(
        collection(db, 'public_events'),
        orderBy('timestampMs', 'desc'),
        limit(eventLimit)
      ),
      (snap) => {
        setEvents(snap.docs.map((d) => d.data() as PublicEventDoc));
      },
      (err) => {
        console.error('[usePublicGameStream:public_events]', err);
      }
    );

    const unsubZones = onSnapshot(
      collection(db, 'geo_zones'),
      (snap) => {
        setGeoZones(snap.docs.map((d) => d.data() as GeoZoneDoc));
      },
      (err) => {
        console.error('[usePublicGameStream:geo_zones]', err);
      }
    );

    return () => {
      unsubState();
      unsubSectors();
      unsubEvents();
      unsubZones();
    };
  }, [eventLimit]);

  return { gameState, sectors, geoZones, events, connected, configured, error };
}

export function usePrivatePlayerStream(uid: string | null | undefined): {
  player: PlayerPrivateDoc | null;
  loading: boolean;
  error: string | null;
} {
  const [player, setPlayer] = useState<PlayerPrivateDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!uid) {
      setPlayer(null);
      setLoading(false);
      return;
    }
    const db = getClientDb();
    if (!db) {
      setLoading(false);
      return;
    }

    setLoading(true);
    const unsub = onSnapshot(
      doc(db, 'players_private', uid),
      (snap) => {
        setPlayer(snap.exists() ? (snap.data() as PlayerPrivateDoc) : null);
        setLoading(false);
        setError(null);
      },
      (err) => {
        console.error('[usePrivatePlayerStream]', err);
        setError('Reconnecting to secure target feed...');
        setLoading(false);
      }
    );

    return () => unsub();
  }, [uid]);

  return { player, loading, error };
}
