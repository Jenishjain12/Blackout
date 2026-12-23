import { NextResponse, type NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import {
  buildRotatingCheckpointQrPayload,
  deriveRotatingCheckpointPin,
  getTimeBucket,
} from '@/lib/checkpoint-hmac';
import { DEFAULT_PIN_ROTATION_SECONDS } from '@/lib/constants';
import { ensureDefaultSectorsAndCheckpoints, getOrInitGameState } from '@/lib/server-game';
import type { CheckpointDoc } from '@/types/game';

/**
 * Authenticated live Kiosk endpoint (`/kiosk/[checkpointId]`).
 * Returns signed rotating QR payload + 4-char unambiguous Backup PIN + countdown.
 * Exposes zero player names, zero target edges, zero secrets.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ checkpointId: string }> }
) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  const { checkpointId } = await context.params;
  await ensureDefaultSectorsAndCheckpoints();
  const [chkSnap, gameState] = await Promise.all([
    getAdminDb().collection('checkpoints').doc(checkpointId).get(),
    getOrInitGameState(),
  ]);

  if (!chkSnap.exists) {
    return NextResponse.json({ error: 'Checkpoint not found.' }, { status: 404 });
  }
  const chk = chkSnap.data() as CheckpointDoc;
  const nowMs = Date.now();
  const activeWave = gameState.activeWave;
  const waveId = activeWave?.status === 'ACTIVE' ? activeWave.waveId : 'STANDBY';
  const rotationSeconds =
    activeWave?.pinRotationSeconds && activeWave.pinRotationSeconds >= 60
      ? activeWave.pinRotationSeconds
      : DEFAULT_PIN_ROTATION_SECONDS;

  const bucket = getTimeBucket(nowMs, rotationSeconds);
  const bucketEndMs = (bucket + 1) * rotationSeconds * 1000;
  const rotatingPin = deriveRotatingCheckpointPin({
    waveId,
    checkpointId: chk.checkpointId,
    bucket,
  });
  const rotatingQrPayload = buildRotatingCheckpointQrPayload({
    waveId,
    checkpointId: chk.checkpointId,
    bucket,
  });

  return NextResponse.json({
    ok: true,
    checkpointId: chk.checkpointId,
    sectorName: chk.sectorName,
    waveActive: activeWave?.status === 'ACTIVE',
    waveNumber: activeWave?.waveNumber ?? null,
    rotationSeconds,
    bucketEndMs,
    serverTimeMs: nowMs,
    rotatingPin,
    rotatingQrPayload,
  });
}
