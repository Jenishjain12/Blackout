import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { parseQrPayload } from '@/lib/qr-utils';
import { getSectorMap } from '@/lib/server-game';
import { formatPublicCode } from '@/lib/game-engine';
import type { PlayerAdminDoc } from '@/types/game';

/**
 * Marshal player lookup — intentionally hides targetId/hunterId so volunteers
 * can verify badges and check-in state without seeing the secret cycle graph.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const rawQuery = (req.nextUrl.searchParams.get('code') || '').trim();
  const db = getAdminDb();
  const sectorMap = await getSectorMap();

  try {
    const snap = await db.collection('players_admin').orderBy('badgeNumber', 'asc').get();
    const allPlayers = snap.docs.map((d) => d.data() as PlayerAdminDoc);

    let matches: PlayerAdminDoc[] = [];

    if (!rawQuery) {
      matches = allPlayers.slice(0, 60);
    } else {
      const qr = parseQrPayload(rawQuery);
      const upper = rawQuery.toUpperCase();

      if (qr.kind === 'CLAIM') {
        matches = allPlayers.filter((p) => p.joinCode === qr.token);
      } else if (qr.kind === 'TAG') {
        matches = allPlayers.filter((p) => p.qrToken === qr.token);
      } else {
        matches = allPlayers.filter(
          (p) =>
            p.joinCode === upper ||
            p.displayName.toUpperCase().includes(upper) ||
            p.rollOrRegNo.toUpperCase().includes(upper) ||
            String(p.badgeNumber) === upper ||
            `#${p.badgeNumber}` === upper
        );
      }
    }

    const sanitized = matches.map((p) => ({
      playerId: p.playerId,
      badgeNumber: p.badgeNumber,
      publicCode: p.publicCode || formatPublicCode(p.badgeNumber),
      badgeUnreadableNeedsReprint: Boolean(p.badgeUnreadableNeedsReprint),
      displayName: p.displayName,
      branch: p.branch,
      year: p.year,
      rollOrRegNo: p.rollOrRegNo,
      joinCode: p.joinCode,
      status: p.status,
      claimed: Boolean(p.uid),
      rulesAccepted: Boolean(p.rulesAcceptedAtMs),
      tagsCount: p.tagsCount,
      isPingExposed: p.isPingExposed,
      lastSectorName: p.lastSectorId ? sectorMap.get(p.lastSectorId)?.name ?? null : null,
      lastCheckInWaveNumber: p.lastCheckInWaveNumber,
      badgeStrikes: p.badgeStrikes ?? 0,
      hasActiveWarning: Boolean(p.activeWarning),
      livenessState: p.livenessState ?? 'ONLINE_ACTIVE',
      gpsOffExpiresAtMs: p.gpsOffExpiresAtMs ?? null,
      livenessExemptUntilMs:
        p.livenessExemptUntilMs && p.livenessExemptUntilMs > Date.now()
          ? p.livenessExemptUntilMs
          : null,
      livenessExemptReason: p.livenessExemptReason ?? null,
    }));

    return NextResponse.json({
      ok: true,
      players: sanitized,
    });
  } catch (err) {
    console.error('[api/marshal/lookup]', err);
    return NextResponse.json({ error: 'Lookup failed.' }, { status: 500 });
  }
}
