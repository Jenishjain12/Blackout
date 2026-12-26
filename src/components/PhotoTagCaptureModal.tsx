'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, RefreshCw, X } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import {
  compressVideoFrameToEvidence,
  type CompressedEvidenceResult,
} from '@/lib/evidence-image';
import { cn, formatTimeIST } from '@/lib/cn';

interface PhotoTagCaptureModalProps {
  open: boolean;
  onClose: () => void;
  gps: { lat: number | null; lng: number | null; accuracyMeters: number | null };
  onSubmitted: (msg: string, cooldownSeconds: number) => void;
}

/**
 * Live-Camera-Only Photo-Tag Modal.
 * ZERO gallery picker, ZERO drag-drop zone, ZERO file inputs.
 * Releases camera tracks cleanly on capture, close, tab hide, or unmount.
 */
export function PhotoTagCaptureModal({
  open,
  onClose,
  gps,
  onSubmitted,
}: PhotoTagCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [captured, setCaptured] = useState<CompressedEvidenceResult | null>(null);
  const [bibNum, setBibNum] = useState('');
  const [unsureBib, setUnsureBib] = useState(false);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    setCamError(null);
    stopTracks();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
    } catch {
      setCamError('Camera permission denied or unavailable. Allow camera access in browser settings.');
    }
  }, [stopTracks]);

  useEffect(() => {
    if (!open) {
      stopTracks();
      setCaptured(null);
      setBibNum('');
      setUnsureBib(false);
      setNote('');
      setError(null);
      return;
    }
    void startCamera();
    const onHide = () => {
      if (document.visibilityState === 'hidden') stopTracks();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      stopTracks();
    };
  }, [open, startCamera, stopTracks]);

  const handleShutter = async () => {
    if (!videoRef.current) return;
    setError(null);
    try {
      const compressed = await compressVideoFrameToEvidence(videoRef.current);
      stopTracks();
      setCaptured(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture frame.');
    }
  };

  const handleSubmit = async () => {
    if (!captured) return;
    setSubmitting(true);
    setError(null);
    try {
      const cleanDigits = bibNum.replace(/\D/g, '');
      const claimedCode =
        !unsureBib && cleanDigits.length > 0
          ? `BLK-${cleanDigits.padStart(3, '0')}`
          : null;

      const res = await apiFetch<{
        ok: true;
        serverReceivedAtMs: number;
        cooldownSeconds: number;
      }>('/api/play/photo-tag', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          claimedTargetPublicCode: claimedCode,
          note: note.trim(),
          clientCapturedAtMs: Date.now(),
          clientGps:
            gps.lat !== null && gps.lng !== null && gps.accuracyMeters !== null
              ? { lat: gps.lat, lng: gps.lng, accuracyMeters: gps.accuracyMeters }
              : null,
          evidence: {
            mimeType: captured.mimeType,
            base64: captured.base64,
            width: captured.width,
            height: captured.height,
            captureSource: 'LIVE_CAMERA',
          },
        }),
      });
      onSubmitted(
        `Capture sent (${formatTimeIST(res.serverReceivedAtMs)}) — pending fast verification.`,
        res.cooldownSeconds
      );
      onClose();
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Could not submit photo-tag.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-obsidian text-ink">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-hairline bg-graphite px-4 py-3">
        <div>
          <p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-crimson-bright">
            LIVE PHOTO-TAG
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-muted">
            CAMERA ONLY • EXIF STRIPPED • ZERO CONTACT
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 w-11 items-center justify-center border border-hairline bg-carbon text-titanium hover:text-ink"
          aria-label="Close camera"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Main View */}
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-3 overflow-y-auto p-4">
        {!captured ? (
          <>
            <div className="relative overflow-hidden border-2 border-hairline-active bg-black" style={{ aspectRatio: '4/3' }}>
              <video
                ref={videoRef}
                playsInline
                muted
                className="h-full w-full object-cover"
              />
              {/* Center tactical reticle */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-36 w-36 border-2 border-dashed border-crimson-bright/80" />
              </div>
              <div className="pointer-events-none absolute bottom-2 left-2 right-2 bg-obsidian/80 px-2 py-1 text-center font-mono text-[9px] uppercase tracking-wider text-titanium">
                Safe ~3–10m range • Capture chest/back bib or clear face/outfit • Zero contact
              </div>
            </div>

            {camError && (
              <div className="border border-crimson bg-crimson/15 p-3 text-xs text-crimson-bright">
                {camError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleShutter()}
              disabled={Boolean(camError)}
              className="touch-target flex w-full items-center justify-center gap-2 bg-crimson py-4 font-mono text-sm font-bold uppercase tracking-[0.2em] text-ink hover:bg-crimson-bright disabled:opacity-40"
            >
              <Camera className="h-5 w-5" />
              Capture Elimination Photo
            </button>
          </>
        ) : (
          <>
            <div className="relative overflow-hidden border border-hairline-active bg-black">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={captured.previewDataUrl}
                alt="Captured photo-tag preview"
                className="max-h-60 w-full object-contain"
              />
              <span className="absolute right-2 top-2 bg-obsidian/85 px-2 py-0.5 font-mono text-[9px] text-emerald-bright">
                {Math.round(captured.byteSize / 1024)} KB • EXIF STRIPPED
              </span>
            </div>

            {/* Fast Bib Number Selector */}
            <div className="border border-hairline bg-graphite p-3">
              <div className="flex items-center justify-between">
                <label className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
                  Target Bib Number (BLK-XXX)
                </label>
                <button
                  type="button"
                  onClick={() => setUnsureBib((v) => !v)}
                  className={cn(
                    'border px-2 py-0.5 font-mono text-[9px] uppercase',
                    unsureBib
                      ? 'border-amber-signal bg-amber-signal/20 text-amber-bright'
                      : 'border-hairline text-muted'
                  )}
                >
                  Unsure — Face Only
                </button>
              </div>
              {!unsureBib && (
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  value={bibNum}
                  onChange={(e) => setBibNum(e.target.value.replace(/\D/g, '').slice(0, 3))}
                  placeholder="042"
                  className="touch-target mt-2 w-full border border-hairline-active bg-obsidian px-3 text-center font-mono text-2xl font-bold tracking-[0.25em] text-ink"
                />
              )}
              <input
                type="text"
                maxLength={160}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional hint (e.g. Blue hoodie near Canteen)"
                className="touch-target mt-2 w-full border border-hairline bg-obsidian px-3 text-xs text-ink"
              />
            </div>

            {error && (
              <div className="border border-crimson bg-crimson/15 p-2.5 text-xs text-crimson-bright">
                {error}
              </div>
            )}

            <div className="grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => {
                  setCaptured(null);
                  void startCamera();
                }}
                className="touch-target inline-flex items-center justify-center gap-1 border border-hairline-active bg-carbon px-4 font-mono text-[10px] uppercase text-titanium"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retake
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmit()}
                className="touch-target flex items-center justify-center gap-2 bg-crimson py-3.5 font-mono text-xs font-bold uppercase tracking-[0.18em] text-ink disabled:opacity-40"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Sending...
                  </>
                ) : (
                  'SUBMIT PHOTO-TAG'
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
