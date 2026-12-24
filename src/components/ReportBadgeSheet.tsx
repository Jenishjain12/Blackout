'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, Loader2, ShieldAlert, X } from 'lucide-react';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';
import { COMPLIANCE_REASON_LABELS } from '@/lib/constants';
import { EvidenceCaptureBox } from '@/components/EvidenceCaptureBox';
import type { CompressedEvidenceResult } from '@/lib/evidence-image';
import { cn } from '@/lib/cn';
import type {
  ComplianceEvidenceSettings,
  ComplianceReason,
  SectorDoc,
} from '@/types/game';

interface ReportBadgeSheetProps {
  open: boolean;
  onClose: () => void;
  sectors: SectorDoc[];
  currentSectorId?: string | null;
  complianceSettings?: ComplianceEvidenceSettings | null;
  onSuccess: (message: string) => void;
}

const REASONS: ComplianceReason[] = [
  'BACK_QR_REMOVED',
  'BACK_QR_COVERED_OR_BAG',
  'WALL_PINNING_BLOCK',
  'REFUSED_SCAN',
  'BADGE_TAMPERED',
  'BLOCKING_OR_SHIELD',
  'EXTERNAL_COLLUSION',
  'UNAUTHORIZED_TRACKER',
  'OTHER',
];

export function ReportBadgeSheet({
  open,
  onClose,
  sectors,
  currentSectorId,
  complianceSettings,
  onSuccess,
}: ReportBadgeSheetProps) {
  const [reason, setReason] = useState<ComplianceReason>('BACK_QR_REMOVED');
  const [sectorId, setSectorId] = useState(currentSectorId || '');
  const [note, setNote] = useState('');
  const [hasOfflineProof, setHasOfflineProof] = useState(false);
  const [evidence, setEvidence] = useState<CompressedEvidenceResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const evidenceEnabled = complianceSettings?.complianceEvidenceEnabled !== false;
  const allowFileUpload = Boolean(complianceSettings?.complianceAllowFileUpload);
  const requiredHint = Boolean(
    complianceSettings?.compliancePhotoRequiredForBackQr &&
      (reason === 'BACK_QR_REMOVED' || reason === 'BACK_QR_COVERED_OR_BAG')
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; message: string }>('/api/play/report-badge', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          reason,
          sectorId: sectorId || null,
          note: note.trim(),
          hasOfflineProof,
          ...(evidence
            ? {
                evidence: {
                  mimeType: evidence.mimeType,
                  base64: evidence.base64,
                  width: evidence.width,
                  height: evidence.height,
                  captureSource: evidence.captureSource,
                },
              }
            : {}),
        }),
      });
      setNote('');
      setHasOfflineProof(false);
      setEvidence(null);
      onSuccess(res.message);
      onClose();
    } catch (err) {
      const e = err as ApiFetchError;
      setError(e.message || 'Could not submit report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-end bg-black/80"
        >
          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="mx-auto w-full max-w-lg border-t border-hairline bg-graphite p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-bright">
                <ShieldAlert className="h-4 w-4" />
                <span className="font-mono text-xs font-semibold uppercase tracking-[0.18em]">
                  Report Hidden / Tampered Back QR
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close report sheet"
                className="touch-target flex items-center justify-center p-1 text-titanium hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-2 border border-hairline bg-obsidian px-3 py-2 text-[11px] leading-relaxed text-titanium">
              Report stays confidential — your target will <strong className="text-ink">NOT</strong> see your name. Warnings always come from <strong className="text-ink">Event Control</strong>.
            </p>

            {error && (
              <div className="mt-3 flex items-start gap-2 border border-crimson/60 bg-crimson/10 p-2.5 text-xs text-crimson-bright">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3.5">
              {/* Reason Pills */}
              <div className="flex flex-wrap gap-2">
                {REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    className={cn(
                      'touch-target border px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] transition',
                      reason === r
                        ? 'border-amber-signal bg-amber-signal/20 text-amber-bright'
                        : 'border-hairline-active bg-obsidian text-titanium hover:border-ink'
                    )}
                  >
                    {COMPLIANCE_REASON_LABELS[r]}
                  </button>
                ))}
              </div>

              {/* Optional Sector Selector */}
              <div className="flex flex-col gap-1">
                <label className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                  Outdoor Sector (Optional)
                </label>
                <select
                  value={sectorId}
                  onChange={(e) => setSectorId(e.target.value)}
                  className="touch-target border border-hairline-active bg-obsidian px-3 font-mono text-xs text-ink outline-none focus:border-amber-signal"
                >
                  <option value="">Unspecified / Moving</option>
                  {sectors.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.shortCode} — {s.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Short Optional Note */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                  <span>Short Note (Optional)</span>
                  <span className="tabular">{note.length}/280</span>
                </div>
                <textarea
                  rows={2}
                  maxLength={280}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Describe briefly what was covered or missing. Never share your location."
                  className="border border-hairline-active bg-obsidian p-2.5 text-xs text-ink outline-none focus:border-amber-signal"
                />
              </div>

              {/* Confidential Live-Camera Evidence Photo */}
              {evidenceEnabled && open && (
                <EvidenceCaptureBox
                  value={evidence}
                  onChange={setEvidence}
                  allowFileUpload={allowFileUpload}
                  requiredHint={requiredHint}
                  disabled={submitting}
                />
              )}

              {/* Offline Proof Flag */}
              <label className="flex cursor-pointer items-center gap-2.5 border border-hairline bg-obsidian px-3 py-2.5 text-xs text-titanium">
                <input
                  type="checkbox"
                  checked={hasOfflineProof}
                  onChange={(e) => setHasOfflineProof(e.target.checked)}
                  className="h-4 w-4 accent-amber-500"
                />
                <span>I have a Marshal nearby or photo proof ready to show in person.</span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="touch-target flex items-center justify-center gap-2 bg-amber-signal px-4 py-3.5 font-mono text-xs font-bold uppercase tracking-[0.16em] text-obsidian transition hover:bg-amber-bright disabled:opacity-40"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Sending Report...
                  </>
                ) : (
                  'Send Confidential Report'
                )}
              </button>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
