'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  compressFileToEvidence,
  compressVideoFrameToEvidence,
  type CompressedEvidenceResult,
} from '@/lib/evidence-image';
import { cn } from '@/lib/cn';

interface EvidenceCaptureBoxProps {
  value: CompressedEvidenceResult | null;
  onChange: (next: CompressedEvidenceResult | null) => void;
  allowFileUpload?: boolean;
  requiredHint?: boolean;
  disabled?: boolean;
  label?: string;
}

/**
 * In-app live rear-camera capture with automatic EXIF/GPS-stripping canvas
 * compression (<= 180 KB JPEG/WebP). Stops all video tracks cleanly on shutter,
 * close, visibility change, or unmount so camera indicator turns off immediately.
 */
export function EvidenceCaptureBox({
  value,
  onChange,
  allowFileUpload = false,
  requiredHint = false,
  disabled = false,
  label = 'Attach Back-Angle Photo (Optional)',
}: EvidenceCaptureBoxProps) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') stopTracks();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      stopTracks();
    };
  }, [stopTracks]);

  const openCamera = async () => {
    setError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Camera unavailable on this browser. You can still submit a text report.');
      return;
    }
    setBusy(true);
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
      setCameraOpen(true);
      // Attach on next frame after video element renders
      setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => undefined);
        }
      }, 30);
    } catch {
      setError(
        'Camera permission denied or unavailable. You can still submit the report without a photo.'
      );
      stopTracks();
    } finally {
      setBusy(false);
    }
  };

  const handleSnap = async () => {
    if (!videoRef.current) return;
    setBusy(true);
    setError(null);
    try {
      const compressed = await compressVideoFrameToEvidence(videoRef.current);
      stopTracks();
      onChange(compressed);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to capture photo.');
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const compressed = await compressFileToEvidence(file);
      onChange(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid photo file.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-hairline bg-obsidian p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-titanium">
          {label}
        </span>
        {value && (
          <span className="tabular font-mono text-[9px] uppercase tracking-wider text-emerald-bright">
            {value.mimeType === 'image/webp' ? 'WEBP' : 'JPEG'} •{' '}
            {Math.round(value.byteSize / 1024)} KB • EXIF STRIPPED
          </span>
        )}
      </div>

      <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
        Frame the upper back or backpack only from a safe distance —{' '}
        <strong className="text-titanium">no faces, no washrooms, no private rooms.</strong>{' '}
        Confidential to Event Control only (never shown to the player; purged after Pravah 2027).
      </p>

      {requiredHint && !value && (
        <p className="mt-1.5 border border-amber-signal/50 bg-amber-signal/10 px-2.5 py-1.5 font-mono text-[10px] text-amber-bright">
          Attach a clear back-angle photo, or alert the nearest Marshal.
        </p>
      )}

      {error && (
        <p className="mt-2 border border-crimson/50 bg-crimson/10 px-2.5 py-1.5 font-mono text-[10px] text-crimson-bright">
          {error}
        </p>
      )}

      {/* Preview state */}
      {value && !cameraOpen && (
        <div className="mt-2.5 flex flex-col gap-2">
          <div className="relative overflow-hidden border border-hairline-active bg-graphite">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={value.previewDataUrl}
              alt="Compressed back-angle evidence preview"
              className="max-h-48 w-full object-contain"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => void openCamera()}
              className="flex h-11 items-center justify-center gap-1.5 border border-hairline-active bg-carbon font-mono text-[10px] uppercase tracking-wider text-ink hover:border-ink disabled:opacity-40"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retake
            </button>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => onChange(null)}
              className="flex h-11 items-center justify-center gap-1.5 border border-crimson/50 bg-crimson/10 font-mono text-[10px] uppercase tracking-wider text-crimson-bright hover:bg-crimson hover:text-ink disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove
            </button>
          </div>
        </div>
      )}

      {/* Live viewfinder state */}
      {cameraOpen && (
        <div className="mt-2.5 flex flex-col gap-2">
          <div className="relative overflow-hidden border border-amber-signal/70 bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="max-h-60 w-full object-cover"
            />
            {/* Subtle framing reticle */}
            <div className="pointer-events-none absolute inset-4 border border-dashed border-amber-signal/50" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSnap()}
              className="flex h-13 min-h-[52px] items-center justify-center gap-2 bg-amber-signal font-mono text-xs font-bold uppercase tracking-wider text-obsidian hover:bg-amber-bright disabled:opacity-40"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              Capture Photo
            </button>
            <button
              type="button"
              onClick={stopTracks}
              className="flex h-13 min-h-[52px] items-center justify-center border border-hairline-active bg-carbon font-mono text-xs uppercase tracking-wider text-titanium hover:text-ink"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Idle action buttons */}
      {!value && !cameraOpen && (
        <div className={cn('mt-2.5 grid gap-2', allowFileUpload ? 'grid-cols-2' : 'grid-cols-1')}>
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => void openCamera()}
            className="flex h-11 items-center justify-center gap-2 border border-hairline-active bg-carbon font-mono text-[10px] font-bold uppercase tracking-wider text-ink hover:border-amber-signal hover:text-amber-bright disabled:opacity-40"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Camera className="h-3.5 w-3.5" />
            )}
            Open Camera
          </button>

          {allowFileUpload && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={disabled || busy}
                onClick={() => fileInputRef.current?.click()}
                className="flex h-11 items-center justify-center gap-2 border border-hairline bg-graphite font-mono text-[10px] uppercase tracking-wider text-titanium hover:border-ink hover:text-ink disabled:opacity-40"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload File
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
