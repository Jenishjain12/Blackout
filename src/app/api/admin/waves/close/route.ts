import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { planWaveClose } from '@/lib/game-engine';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  writeAuditLog,
} from '@/lib/server-game';
import type { PlayerAdminDoc, WaveDoc } from '@/types/game';

export async function POST(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const db = getAdminDb();
  const nowMs = Date.now();
  const state = await getOrInitGameState();
  const sectorMap = await getSectorMap();

  if (!state.activeWave || state.activeWave.status !== 'ACTIVE') {
    return NextResponse.json(
      { error: 'No active Blackout Wave to close.' },
      { status: 409 }
    );
  }

  try {
    const waveRef = db.collection('waves').doc(state.activeWave.waveId);
    const waveSnap = await waveRef.get();
    if (!waveSnap.exists) {
      return NextResponse.json({ error: 'Active wave document not found.' }, { status: 404 });
    }
    const wave = waveSnap.data() as WaveDoc;

    const allSnap = await db.collection('players_admin').get();
    const byId = new Map<string, PlayerAdminDoc>();
    const alivePlayers: PlayerAdminDoc[] = [];

    for (const d of allSnap.docs) {
      const p = d.data() as PlayerAdminDoc;
      byId.set(p.playerId, p);
      if (p.status === 'ALIVE') alivePlayers.push(p);
    }

    const checkedSet = new Set(wave.checkedInPlayerIds);
    const campers = planWaveClose(alivePlayers, checkedSet);
    const camperIds = campers.map((c) => c.playerId);

    const batch = db.batch();

    for (const camper of campers) {
      const player = byId.get(camper.playerId);
      if (!player) continue;

      const sectorName = camper.lastSectorId
        ? sectorMap.get(camper.lastSectorId)?.name ?? 'Sector Unreported — Last Active Near Check-In'
        : 'Sector Unreported — Last Active Near Check-In';

      batch.update(db.collection('players_admin').doc(player.playerId), {
        isPingExposed: true,
        exposedAtMs: nowMs,
        updatedAtMs: nowMs,
      });

      if (player.uid) {
        batch.set(
          db.collection('players_private').doc(player.uid),
          { isSelfPingExposed: true, updatedAtMs: nowMs },
          { merge: true }
        );
      }

      // Send broad Sector Ping strictly to the camper's HUNTER (never public!)
      if (player.hunterId) {
        const hunter = byId.get(player.hunterId);
        if (hunter?.uid && hunter.status === 'ALIVE') {
          const hPrivRef = db.collection('players_private').doc(hunter.uid);
          batch.set(
            hPrivRef,
            {
              target: {
                displayName: player.displayName,
                branch: player.branch,
                year: player.year,
                avatarInitials: player.displayName
                  .trim()
                  .split(/\s+/)
                  .map((s) => s[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase(),
                badgeNumber: player.badgeNumber,
                lastKnownPing: {
                  sectorId: camper.lastSectorId,
                  sectorName,
                  pingedAtMs: nowMs,
                  reason: 'MISSED_WAVE',
                },
              },
              updatedAtMs: nowMs,
            },
            { merge: true }
          );
        }
      }
    }

    batch.update(waveRef, {
      status: 'CLOSED',
      closedAtMs: nowMs,
      exposedPlayerIds: camperIds,
      exposedCount: camperIds.length,
    });

    batch.set(
      gameStateRef(),
      {
        activeWave: {
          ...state.activeWave,
          status: 'CLOSED',
          exposedCount: camperIds.length,
          checkedInCount: wave.checkedInPlayerIds.length,
        },
        serverTimeMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );

    await batch.commit();

    await addPublicEvent(
      {
        type: 'WAVE_END',
        waveNumber: wave.waveNumber,
        message:
          camperIds.length > 0
            ? `BLACKOUT WAVE ${wave.waveNumber} CLOSED — ${camperIds.length} operative(s) failed check-in. Sector pings dispatched to assigned hunters.`
            : `BLACKOUT WAVE ${wave.waveNumber} CLOSED — All active operatives checked in.`,
        attributionState: state.attributionMode,
      },
      nowMs
    );

    await writeAuditLog({
      action: 'WAVE_CLOSED',
      actorRole: 'ADMIN',
      actorId: auth.user.uid,
      actorLabel: auth.user.email || 'Admin',
      metadata: {
        waveId: wave.waveId,
        waveNumber: wave.waveNumber,
        checkedInCount: wave.checkedInPlayerIds.length,
        exposedCount: camperIds.length,
        exposedPlayerIds: camperIds,
      },
    });

    return NextResponse.json({
      ok: true,
      exposedCount: camperIds.length,
      checkedInCount: wave.checkedInPlayerIds.length,
      message: `Wave ${wave.waveNumber} closed. ${camperIds.length} missed check-in(s) pinged to hunters.`,
    });
  } catch (err) {
    console.error('[api/admin/waves/close]', err);
    return NextResponse.json({ error: 'Failed to close Blackout Wave.' }, { status: 500 });
  }
}
