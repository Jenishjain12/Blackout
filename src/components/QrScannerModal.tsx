'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Flashlight, FlashlightOff, Keyboard, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/cn';

interface QrScannerViewProps {
  active: boolean;
  onScan: (decodedText: string) => void;
  onFallbackToCode?: () => void;
  helperText?: string;
  className?: string;
}

interface ScannerInstance {
  isScanning?: boolean;
  stop: () => Promise<void>;
  clear: () => void;
}

function safeStopAndClear(instance: ScannerInstance | null): void {
  if (!instance) return;
  try {
    if (instance.isScanning) {
      Promise.resolve(instance.stop())
        .catch(() => undefined)
        .finally(() => {
          try {
            instance.clear();
          } catch {
            // ignore DOM cleanup races
          }
        });
    } else {
      try {
        instance.clear();
      } catch {
        // ignore DOM cleanup races
      }
    }
  } catch {
    // html5-qrcode throws synchronously when stop() is called while not running
    try {
      instance.clear();
    } catch {
      // ignore
    }
  }
}

/**
 * Mobile-resilient live camera QR scanner using `html5-qrcode`.
 * Gracefully handles synchronous html5-qrcode stop() throws, rapid remounts,
 * NotAllowedError / NotFoundError / non-HTTPS contexts, and always offers
 * a clean fallback to manual 4-digit code entry.
 */
export function QrScannerView({
  active,
  onScan,
  onFallbackToCode,
  helperText = 'Align the QR code inside the frame brackets',
  className,
}: QrScannerViewProps) {
  const reactId = useId();
  const containerId = `blackout-qr-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const scannerRef = useRef<ScannerInstance | null>(null);
  const onScanRef = useRef(onScan);
  const lockedRef = useRef(false);

  const [status, setStatus] = useState<'INIT' | 'READY' | 'ERROR'>('INIT');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [supportsTorch, setSupportsTorch] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    lockedRef.current = false;
    setStatus('INIT');
    setErrorMsg(null);

    const startScanner = async () => {
      if (
        typeof window !== 'undefined' &&
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setStatus('ERROR');
        setErrorMsg(
          'Camera requires HTTPS. Open the HTTPS site URL or switch to the 4-Digit Code tab.'
        );
        return;
      }

      // Ensure container node is mounted in DOM before initializing html5-qrcode
      const hostEl = document.getElementById(containerId);
      if (!hostEl) return;

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (cancelled) return;

        // Headless camera-only Html5Qrcode (zero file-picker/gallery upload UI!)
        const instance = new Html5Qrcode(containerId, {
          verbose: false,
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          useBarCodeDetectorIfSupported: true,
        }) as unknown as ScannerInstance & {
          start: (
            cameraIdOrConfig: MediaTrackConstraints,
            configuration: { fps: number; qrbox: { width: number; height: number }; aspectRatio: number },
            qrCodeSuccessCallback: (decodedText: string) => void,
            qrCodeErrorCallback: (errorMessage: string) => void
          ) => Promise<null>;
        };
        scannerRef.current = instance;

        await instance.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            qrbox: { width: 220, height: 220 },
            aspectRatio: 1.0,
          },
          (decodedText) => {
            if (lockedRef.current || cancelled) return;
            lockedRef.current = true;
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              navigator.vibrate(40);
            }
            onScanRef.current(decodedText);
          },
          () => {
            // Frame miss — normal while aiming camera
          }
        );

        if (cancelled) {
          safeStopAndClear(instance);
          if (scannerRef.current === instance) scannerRef.current = null;
          return;
        }

        try {
          const videoEl = document.querySelector(`#${containerId} video`) as HTMLVideoElement | null;
          const track = (videoEl?.srcObject as MediaStream | null)?.getVideoTracks?.()[0];
          const caps = track?.getCapabilities?.() as { torch?: boolean } | undefined;
          setSupportsTorch(Boolean(caps?.torch));
        } catch {
          setSupportsTorch(false);
        }

        setStatus('READY');
      } catch (err) {
        if (cancelled) return;
        safeStopAndClear(scannerRef.current);
        scannerRef.current = null;

        const name = err instanceof Error ? err.name : '';
        const msg = err instanceof Error ? err.message : String(err);
        setStatus('ERROR');
        if (name === 'NotAllowedError' || msg.toLowerCase().includes('permission')) {
          setErrorMsg(
            'Camera permission denied. Allow camera access in browser settings or use the 4-Digit Code tab.'
          );
        } else if (name === 'NotFoundError' || msg.toLowerCase().includes('device')) {
          setErrorMsg(
            'No rear camera detected on this device. Switch to the 4-Digit Code tab.'
          );
        } else {
          setErrorMsg(
            'Unable to start camera viewfinder on this browser. Switch to the 4-Digit Code tab.'
          );
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      const current = scannerRef.current;
      scannerRef.current = null;
      safeStopAndClear(current);
    };
  }, [active, containerId, retryCount]);

  const toggleTorch = async () => {
    try {
      const videoEl = document.querySelector(`#${containerId} video`) as HTMLVideoElement | null;
      const track = (videoEl?.srcObject as MediaStream | null)?.getVideoTracks?.()[0];
      if (!track) return;
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Torch unsupported on this hardware
    }
  };

  return (
    <div className={cn('relative flex flex-col gap-3', className)}>
      <div className="relative aspect-square w-full overflow-hidden border border-hairline bg-obsidian">
        <div id={containerId} className="blackout-qr-reader h-full w-full" />

        {/* Hairline Leica-style corner reticle brackets */}
        {status === 'READY' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-56 w-56">
              <span className="absolute left-0 top-0 h-7 w-7 border-l-2 border-t-2 border-ink" />
              <span className="absolute right-0 top-0 h-7 w-7 border-r-2 border-t-2 border-ink" />
              <span className="absolute bottom-0 left-0 h-7 w-7 border-b-2 border-l-2 border-ink" />
              <span className="absolute bottom-0 right-0 h-7 w-7 border-b-2 border-r-2 border-ink" />
            </div>
          </div>
        )}

        {status === 'INIT' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-obsidian/95 px-6 text-center">
            <Camera className="h-7 w-7 animate-pulse text-titanium" />
            <p className="font-mono text-xs uppercase tracking-widest text-titanium">
              Initializing Camera...
            </p>
          </div>
        )}

        {status === 'ERROR' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-obsidian px-6 text-center">
            <Camera className="h-8 w-8 text-amber-signal" />
            <p className="max-w-xs text-sm leading-relaxed text-ink">
              {errorMsg}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setRetryCount((c) => c + 1)}
                className="touch-target inline-flex items-center gap-2 border border-hairline-active bg-graphite px-4 py-2 font-mono text-xs uppercase tracking-wider text-ink transition hover:border-ink"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </button>
              {onFallbackToCode && (
                <button
                  type="button"
                  onClick={onFallbackToCode}
                  className="touch-target inline-flex items-center gap-2 bg-crimson px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink transition hover:bg-crimson-bright"
                >
                  <Keyboard className="h-3.5 w-3.5" />
                  Use 4-Digit Code
                </button>
              )}
            </div>
          </div>
        )}

        {/* Torch toggle */}
        {status === 'READY' && supportsTorch && (
          <button
            type="button"
            onClick={toggleTorch}
            aria-label="Toggle flashlight"
            className="touch-target absolute bottom-3 right-3 z-20 flex items-center justify-center border border-hairline-active bg-obsidian/85 p-2.5 text-ink hover:border-ink"
          >
            {torchOn ? (
              <FlashlightOff className="h-4 w-4 text-amber-bright" />
            ) : (
              <Flashlight className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <p className="text-center font-mono text-[11px] uppercase tracking-wider text-muted">
        {helperText}
      </p>
      <p className="text-center font-mono text-[10px] text-amber-bright/90">
        Live badge scan within arm&apos;s reach only — scanning off another screen is a disqualifiable offense.
      </p>
    </div>
  );
}
