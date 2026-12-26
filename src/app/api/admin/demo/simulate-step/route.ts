import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { isDemoModeAllowed } from '@/lib/env';
import { adminDemoSimulateExtendedSchema } from '@/lib/validation';
import { executeAtomicTag } from '@/lib/tag-transaction';
import { generateRotatingWaveCode, planWaveClose } from '@/lib/game-engine';
import { getLocationStore } from '@/lib/location-store';
import { triggerGlobalRevealAndSweep } from '@/lib/gps-service';
import { eliminateForSafeZone } from '@/lib/safe-zone-service';
import { eliminateForRedZone } from '@/lib/gps-service';
import {
  addPublicEvent,
  gameStateRef,
  getOrInitGameState,
  getSectorMap,
  recomputeAndUpdatePublicState,
} from '@/lib/server-game';
import type { ComplianceReportDoc, PlayerAdminDoc, SectorDoc, WaveDoc } from '@/types/game';

/**
 * Triggers one realistic game beat for faculty/committee demos:
 * elimination tag, Blackout Wave start/close with camper exposure, or sector shrink.
 */
export async function POST(req: Request) {
  const csrf = verifySameOrigin(req);
  if (!csrf.ok) return csrf.response;

  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  if (!isDemoModeAllowed()) {
    return NextResponse.json(
      { error: 'Demo mode is disabled in production (ALLOW_DEMO_MODE=false).' },
      { status: 403 }
    );
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = adminDemoSimulateExtendedSchema.safeParse(body);
  const requestedType = parsed.success ? parsed.data.type : 'AUTO';

  const db = getAdminDb();
  const state = await getOrInitGameState();
  const sectorMap = await getSectorMap();
  const nowMs = Date.now();

  const aliveSnap = await db
    .collection('players_admin')
    .where('status', '==', 'ALIVE')
    .get();
  const alive = aliveSnap.docs.map((d) => d.data() as PlayerAdminDoc);

  if (alive.length < 2) {
    return NextResponse.json(
      { error: 'Need at least 2 alive players to simulate events. Seed demo players first.' },
      { status: 400 }
    );
  }

  let step = requestedType;
  if (step === 'AUTO') {
    if (state.activeWave?.status === 'ACTIVE') {
      step = 'WAVE_CLOSE';
    } else if (state.totalEliminations === 2 && !state.activeWave) {
      step = 'WAVE_START';
    } else if (alive.length === 8) {
      step = 'SHRINK_SECTOR';
    } else {
      step = 'TAG';
    }
  }

  try {
    if (step === 'SIM_GPS_OFF') {
      const target = alive[0];
      const startedAtMs = nowMs - 280_000; // 4m 40s elapsed -> 00:20 LEFT!
      const expiresAtMs = nowMs + 20_000;
      const batch = db.batch();
      batch.set(
        db.collection('player_locations').doc(target.playerId),
        {
          playerId: target.playerId,
          lastSeenAtMs: nowMs,
          serverUpdatedAtMs: nowMs,
          gpsHealth: 'PERMISSION_DENIED',
          lastClientEvent: 'GPS_ERROR',
          gpsOffStartedAtMs: startedAtMs,
          gpsOffExpiresAtMs: expiresAtMs,
          isDemo: true,
        },
        { merge: true }
      );
      batch.set(
        db.collection('players_admin').doc(target.playerId),
        {
          livenessState: 'GPS_OFF',
          gpsOffExpiresAtMs: expiresAtMs,
          gpsPermissionState: 'DENIED',
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await batch.commit();
      return NextResponse.json({
        ok: true,
        step: 'SIM_GPS_OFF',
        message: `${target.displayName} simulated GPS OFF (4m 40s elapsed — 00:20 remaining!).`,
      });
    }

    if (step === 'SIM_OFFLINE') {
      const target = alive[0];
      const staleAtMs = nowMs - 140_000; // 2m 20s silent -> ~2m 40s LEFT!
      const batch = db.batch();
      batch.set(
        db.collection('player_locations').doc(target.playerId),
        {
          playerId: target.playerId,
          lastSeenAtMs: staleAtMs,
          serverUpdatedAtMs: staleAtMs,
          gpsHealth: 'OK',
          lastClientEvent: 'PING_OK',
          isDemo: true,
        },
        { merge: true }
      );
      batch.set(
        db.collection('players_admin').doc(target.playerId),
        {
          livenessState: 'OFFLINE',
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await batch.commit();
      return NextResponse.json({
        ok: true,
        step: 'SIM_OFFLINE',
        message: `${target.displayName} simulated OFFLINE (2m 20s silent — ~02:40 remaining!).`,
      });
    }

    if (step === 'STEP_YELLOW_ZONE') {
      const target = alive[0];
      const yState = {
        active: true,
        sourceZoneId: 'demo-yellow-buffer',
        sourceZoneName: 'Demo Outer Warning Zone',
        sourceZoneType: 'RED_ZONE' as const,
        startedAtMs: nowMs,
        expiresAtMs: nowMs + 20_000,
        durationSeconds: 20,
        frozenRemainingMs: null,
        escapeBearingDeg: 45,
        escapeDistanceMeters: 9,
        escapeCardinal: 'NE',
        accuracyMeters: 10,
      };
      const batch = db.batch();
      batch.set(
        db.collection('players_admin').doc(target.playerId),
        {
          yellowZoneState: yState,
          yellowWarningsCount: (target.yellowWarningsCount ?? 0) + 1,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      if (target.uid) {
        batch.set(
          db.collection('players_private').doc(target.uid),
          { yellowZoneState: yState, updatedAtMs: nowMs },
          { merge: true }
        );
      }
      await batch.commit();
      return NextResponse.json({
        ok: true,
        step: 'STEP_YELLOW_ZONE',
        message: `${target.displayName} stepped into Yellow Zone (20s countdown live!).`,
      });
    }

    if (step === 'CROSS_RED_ZONE') {
      const target = alive[0];
      await eliminateForRedZone({
        playerId: target.playerId,
        zoneName: 'Demo Restricted Red Zone',
        triggerSource: 'LIVE_PING',
        actorRole: 'ADMIN',
        actorId: auth.user.uid,
        actorLabel: auth.user.email || 'Admin Demo',
        nowMs,
      });
      return NextResponse.json({
        ok: true,
        step: 'CROSS_RED_ZONE',
        message: `${target.displayName} crossed straight into inner Red Zone — immediately eliminated!`,
      });
    }

    if (step === 'MANHUNT_WAVE_30S') {
      const wavesSnap = await db.collection('waves').orderBy('waveNumber', 'desc').limit(1).get();
      const waveNumber = wavesSnap.empty
        ? 1
        : ((wavesSnap.docs[0].data() as WaveDoc).waveNumber ?? 0) + 1;
      const waveRef = db.collection('waves').doc();
      const preRollMs = Math.max(0, parsed.success ? parsed.data.preRollSeconds ?? 3 : 3) * 1000;
      const startedAtMs = nowMs + preRollMs;
      const endsAtMs = startedAtMs + 30 * 1000;
      const wave: WaveDoc = {
        waveId: waveRef.id,
        waveNumber,
        announcedAtMs: nowMs,
        startedAtMs,
        endsAtMs,
        closedAtMs: null,
        status: 'ACTIVE',
        instructions: 'DEMO MANHUNT WAVE — Target signal live for 30s, then goes dark!',
        requireRotatingCode: false,
        requiresCheckpointScan: false,
        requiredCheckpointsCount: 0,
        checkedInPlayerIds: [],
        exposedPlayerIds: [],
        exposedCount: 0,
        totalActiveAtStart: alive.length,
        checkpoints: [],
      };
      await waveRef.set(wave);
      await gameStateRef().set(
        {
          activeWave: {
            waveId: wave.waveId,
            waveNumber,
            status: 'ACTIVE',
            announcedAtMs: nowMs,
            startedAtMs,
            endsAtMs,
            instructions: wave.instructions,
            requireRotatingCode: false,
            requiresCheckpointScan: false,
            checkedInCount: 0,
            totalActiveAtStart: alive.length,
            exposedCount: 0,
          },
          serverTimeMs: nowMs,
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await addPublicEvent(
        {
          type: 'WAVE_START',
          waveNumber,
          message: `BLACKOUT WAVE ${waveNumber} LIVE (30s) — Target signals exposed on radar.`,
          attributionState: state.attributionMode,
        },
        nowMs
      );
      return NextResponse.json({
        ok: true,
        step: 'MANHUNT_WAVE_30S',
        message: `Launched 30s Manhunt Wave #${waveNumber}! Target dots are now LIVE on /play.`,
      });
    }

    if (step === 'END_WAVE_DARK') {
      if (state.activeWave?.status === 'ACTIVE') {
        await db.collection('waves').doc(state.activeWave.waveId).update({
          status: 'CLOSED',
          closedAtMs: nowMs,
        });
        await gameStateRef().set(
          {
            activeWave: {
              ...state.activeWave,
              status: 'CLOSED',
              exposedCount: 0,
            },
            serverTimeMs: nowMs,
            updatedAtMs: nowMs,
          },
          { merge: true }
        );
        await addPublicEvent(
          {
            type: 'WAVE_END',
            waveNumber: state.activeWave.waveNumber,
            message: `BLACKOUT WAVE ${state.activeWave.waveNumber} ENDED — Signals dark.`,
            attributionState: state.attributionMode,
          },
          nowMs
        );
      }
      return NextResponse.json({
        ok: true,
        step: 'END_WAVE_DARK',
        message: 'Wave ended — player radar is now DARK (Admin view stays live).',
      });
    }

    if (step === 'SAFE_ZONE_ELIMINATE') {
      const target = alive[crypto.randomInt(0, alive.length)];
      const res = await eliminateForSafeZone({
        playerId: target.playerId,
        zoneId: 'demo-safe-zone',
        zoneName: 'Gyandan Resource Centre (Demo)',
        lat: null,
        lng: null,
        accuracyMeters: 11,
        triggerSource: 'LIVE_PING',
        actorRole: 'SYSTEM',
        actorId: auth.user.uid,
        actorLabel: 'Demo Simulator',
        reasonNote: 'Simulated Safe Zone violation.',
        nowMs,
      });
      return NextResponse.json({
        ok: true,
        step: 'SAFE_ZONE_ELIMINATE',
        message: `${res.displayName || 'Player'} eliminated instantly (Safe Zone Entry) — former hunter received new target!`,
      });
    }

    if (step === 'MOVE_PLAYERS') {
      const locs = await getLocationStore().getAllLiveLocations();
      const demoLocs = locs.filter((l) => l.isDemo);
      const batch = db.batch();
      for (const l of demoLocs) {
        const dLat = (crypto.randomInt(-20, 21) / 100_000);
        const dLng = (crypto.randomInt(-20, 21) / 100_000);
        batch.update(db.collection('player_locations').doc(l.playerId), {
          lat: l.lat + dLat,
          lng: l.lng + dLng,
          accuracyMeters: crypto.randomInt(6, 15),
          serverUpdatedAtMs: nowMs,
          clientTimestampMs: nowMs,
        });
      }
      await batch.commit();
      return NextResponse.json({
        ok: true,
        step: 'MOVE_PLAYERS',
        message: `Moved ${demoLocs.length} demo operatives across the campus map.`,
      });
    }

    if (step === 'REVEAL_SWEEP') {
      const summary = await triggerGlobalRevealAndSweep({
        triggeredBy: 'ADMIN_MANUAL',
        durationSeconds: 10,
        actorId: auth.user.uid,
        actorLabel: 'Demo Simulator',
        nowMs,
      });
      return NextResponse.json({
        ok: true,
        step: 'REVEAL_SWEEP',
        message: `Triggered 10s Global Reveal & Red Zone Sweep (${summary.restrictedCount} restricted).`,
      });
    }

    if (step === 'BADGE_REPORT') {
      const hunter = alive[crypto.randomInt(0, alive.length)];
      const accused = alive.find((p) => p.playerId === hunter.targetId);
      if (!accused) {
        return NextResponse.json({ error: 'Selected demo hunter has no active target.' }, { status: 409 });
      }
      const sectorList = Array.from(sectorMap.values());
      const randomSector = sectorList[crypto.randomInt(0, sectorList.length)] ?? null;
      const reasons = [
        'BACK_QR_REMOVED',
        'BACK_QR_COVERED_OR_BAG',
        'WALL_PINNING_BLOCK',
        'REFUSED_SCAN',
        'BADGE_TAMPERED',
      ] as const;
      const reason = reasons[crypto.randomInt(0, reasons.length)];
      const reportRef = db.collection('compliance_reports').doc();
      const report: ComplianceReportDoc = {
        id: reportRef.id,
        source: 'HUNTER_REPORT',
        reporterPlayerId: hunter.playerId,
        reporterMarshalId: null,
        accusedPlayerId: accused.playerId,
        accusedDisplayName: accused.displayName,
        hunterWasEliminatedSince: false,
        reason,
        sectorId: randomSector?.id ?? null,
        note: `[DEMO] Target appeared to cover/remove badge near ${randomSector?.name || 'outdoor path'}.`,
        hasOfflineProof: true,
        phaseAtReport: state.phase,
        status: 'OPEN',
        actionBy: null,
        actionNote: null,
        strikeNumberIssued: null,
        isDemo: true,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        resolvedAtMs: null,
      };
      await reportRef.set(report);
      return NextResponse.json({
        ok: true,
        step: 'BADGE_REPORT',
        message: `Simulated badge-hiding report against ${accused.displayName}. Open the Compliance tab in /admin or /marshal to review!`,
      });
    }

    if (step === 'TAG') {
      const hunter = alive[crypto.randomInt(0, alive.length)];
      const targetDoc = alive.find((p) => p.playerId === hunter.targetId);
      if (!targetDoc) {
        return NextResponse.json({ error: 'Selected hunter has no active target.' }, { status: 409 });
      }
      const sectorList = Array.from(sectorMap.values()).filter((s) => s.status !== 'LOCKED');
      const randomSector = sectorList[crypto.randomInt(0, sectorList.length)] ?? null;

      const res = await executeAtomicTag({
        hunterPlayerId: hunter.playerId,
        method: 'QR',
        tokenOrCode: targetDoc.qrToken,
        sectorId: randomSector?.id ?? null,
        actorRole: 'SYSTEM',
        actorId: auth.user.uid,
        actorLabel: 'Demo Simulator',
        note: 'Committee Demo Step',
      });

      if (!res.ok) {
        return NextResponse.json({ error: res.message }, { status: res.httpStatus });
      }

      return NextResponse.json({
        ok: true,
        step: 'TAG',
        message: `Simulated elimination in ${randomSector?.name || 'campus'} — ${res.newAliveCount} alive.${res.gameEnded ? ' CHAMPION CROWNED!' : ''}`,
      });
    }

    if (step === 'WAVE_START') {
      const wavesSnap = await db.collection('waves').orderBy('waveNumber', 'desc').limit(1).get();
      const waveNumber = wavesSnap.empty
        ? 1
        : ((wavesSnap.docs[0].data() as WaveDoc).waveNumber ?? 0) + 1;
      const waveRef = db.collection('waves').doc();
      const endsAtMs = nowMs + 10 * 60 * 1000;
      const wave: WaveDoc = {
        waveId: waveRef.id,
        waveNumber,
        startedAtMs: nowMs,
        endsAtMs,
        closedAtMs: null,
        status: 'ACTIVE',
        instructions: 'Scan any outdoor Checkpoint QR before the timer hits 00:00.',
        requireRotatingCode: false,
        requiredCheckpointsCount: 1,
        checkedInPlayerIds: [],
        exposedPlayerIds: [],
        exposedCount: 0,
        totalActiveAtStart: alive.length,
        checkpoints: Array.from(sectorMap.values()).slice(0, 4).map((s) => ({
          checkpointId: `chk-${s.id}`,
          label: `${s.name} Poster`,
          sectorId: s.id,
          sectorName: s.name,
          rotatingCode: generateRotatingWaveCode(),
        })),
      };
      await waveRef.set(wave);
      await gameStateRef().set(
        {
          activeWave: {
            waveId: wave.waveId,
            waveNumber,
            status: 'ACTIVE',
            startedAtMs: nowMs,
            endsAtMs,
            instructions: wave.instructions,
            requireRotatingCode: false,
            checkedInCount: 0,
            totalActiveAtStart: alive.length,
            exposedCount: 0,
          },
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await addPublicEvent(
        {
          type: 'WAVE_START',
          waveNumber,
          message: `BLACKOUT WAVE ${waveNumber} ACTIVE — 10m to scan an outdoor Checkpoint QR.`,
          attributionState: state.attributionMode,
        },
        nowMs
      );
      return NextResponse.json({
        ok: true,
        step: 'WAVE_START',
        message: `Launched Blackout Wave ${waveNumber}. Click Auto-Simulate again to close wave & expose campers.`,
      });
    }

    if (step === 'WAVE_CLOSE' && state.activeWave?.status === 'ACTIVE') {
      // Simulate ~75% check-in rate so 25% campers get exposed
      const checkedIds = new Set<string>();
      for (let i = 0; i < alive.length; i++) {
        if (i % 4 !== 0) checkedIds.add(alive[i].playerId);
      }
      const campers = planWaveClose(alive, checkedIds);
      const batch = db.batch();
      for (const c of campers) {
        batch.update(db.collection('players_admin').doc(c.playerId), {
          isPingExposed: true,
          exposedAtMs: nowMs,
          updatedAtMs: nowMs,
        });
      }
      batch.update(db.collection('waves').doc(state.activeWave.waveId), {
        status: 'CLOSED',
        closedAtMs: nowMs,
        checkedInPlayerIds: Array.from(checkedIds),
        exposedPlayerIds: campers.map((c) => c.playerId),
        exposedCount: campers.length,
      });
      batch.set(
        gameStateRef(),
        {
          activeWave: {
            ...state.activeWave,
            status: 'CLOSED',
            checkedInCount: checkedIds.size,
            exposedCount: campers.length,
          },
          updatedAtMs: nowMs,
        },
        { merge: true }
      );
      await batch.commit();

      await addPublicEvent(
        {
          type: 'WAVE_END',
          waveNumber: state.activeWave.waveNumber,
          message: `BLACKOUT WAVE ${state.activeWave.waveNumber} CLOSED — ${campers.length} operative(s) exposed. Broad sector pings sent to hunters.`,
          attributionState: state.attributionMode,
        },
        nowMs
      );
      return NextResponse.json({
        ok: true,
        step: 'WAVE_CLOSE',
        message: `Closed wave: ${checkedIds.size} safe, ${campers.length} campers exposed.`,
      });
    }

    // SHRINK_SECTOR
    const sectors = Array.from(sectorMap.values()).sort((a, b) => b.order - a.order);
    const outerActive = sectors.find((s) => !s.isCentralHub && s.status === 'ACTIVE');
    const outerClosing = sectors.find((s) => !s.isCentralHub && s.status === 'CLOSING_SOON');
    const targetSector: SectorDoc | undefined = outerClosing ?? outerActive;
    if (!targetSector) {
      return NextResponse.json({
        ok: true,
        step: 'SHRINK_SECTOR',
        message: 'Only the Central Hub remains active!',
      });
    }
    const nextStatus = targetSector.status === 'ACTIVE' ? 'CLOSING_SOON' : 'LOCKED';
    await db.collection('sectors').doc(targetSector.id).update({ status: nextStatus });
    await recomputeAndUpdatePublicState({ phase: 'SHRINKING_ZONE' });
    await addPublicEvent(
      {
        type: 'SECTOR_CHANGE',
        sectorId: targetSector.id,
        sectorName: targetSector.name,
        message: `PERIMETER UPDATE: ${targetSector.name} → ${nextStatus.replace('_', ' ')}`,
        attributionState: state.attributionMode,
      },
      nowMs
    );
    return NextResponse.json({
      ok: true,
      step: 'SHRINK_SECTOR',
      message: `${targetSector.name} moved to ${nextStatus.replace('_', ' ')}.`,
    });
  } catch (err) {
    console.error('[api/admin/demo/simulate-step]', err);
    return NextResponse.json({ error: 'Simulation step failed.' }, { status: 500 });
  }
}
