'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, LogOut } from 'lucide-react';
import { PhotoReviewDashboard } from '@/components/admin/PhotoReviewDashboard';
import { apiFetch, type ApiFetchError } from '@/lib/api-client';

export default function ReviewsPage() {
  const [checked, setChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [actorLabel, setActorLabel] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  useEffect(() => {
    apiFetch<{ authenticated: boolean; actorLabel?: string }>('/api/review/auth')
      .then((res) => {
        if (res.authenticated) {
          setAuthenticated(true);
          setActorLabel(res.actorLabel || 'Reviewer');
        }
      })
      .catch(() => undefined)
      .finally(() => setChecked(true));
  }, []);

  const showToast = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 3_500);
  };

  if (!checked) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian text-muted">
        <Loader2 className="h-5 w-5 animate-spin" />
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-obsidian px-5 text-ink">
        <div className="w-full max-w-sm border border-hairline bg-graphite p-6">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-crimson-bright">
            BLACKOUT // PHOTO VERIFICATION DESK
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">1–2s Review Cockpit</h1>
          <p className="mt-1 text-xs text-muted">
            Sign in with the Reviewer PIN, or open from an active Marshal/Admin session.
          </p>
          {err && (
            <div className="mt-4 border border-crimson bg-crimson/10 p-3 text-xs text-crimson-bright">
              {err}
            </div>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setErr(null);
              try {
                const res = await apiFetch<{ ok: true; actorLabel: string }>('/api/review/auth', {
                  method: 'POST',
                  body: JSON.stringify({ pin: pin.trim() }),
                });
                setActorLabel(res.actorLabel);
                setAuthenticated(true);
                setPin('');
              } catch (e2) {
                setErr((e2 as ApiFetchError).message || 'Invalid Reviewer PIN.');
              } finally {
                setBusy(false);
              }
            }}
            className="mt-4 flex flex-col gap-3"
          >
            <input
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Reviewer PIN"
              className="touch-target border border-hairline-active bg-obsidian px-4 py-3 text-center font-mono text-xl tracking-[0.3em] text-ink"
            />
            <button
              type="submit"
              disabled={busy || pin.trim().length < 4}
              className="touch-target bg-crimson py-3 font-mono text-xs font-bold uppercase tracking-[0.18em] text-ink disabled:opacity-40"
            >
              {busy ? 'Verifying...' : 'Unlock Review Desk'}
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-obsidian p-4 text-ink">
      <header className="mb-4 flex items-center justify-between border-b border-hairline pb-3">
        <div className="flex items-center gap-3">
          <Link href="/marshal" className="text-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.18em]">
              Photo-Tag Verification Desk
            </p>
            <p className="font-mono text-[10px] text-emerald-bright">{actorLabel}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={async () => {
            await apiFetch('/api/review/logout', { method: 'POST' }).catch(() => undefined);
            setAuthenticated(false);
          }}
          className="inline-flex h-10 items-center gap-1.5 border border-hairline bg-carbon px-3 font-mono text-[10px] uppercase text-titanium"
        >
          <LogOut className="h-3.5 w-3.5" /> Lock
        </button>
      </header>

      <PhotoReviewDashboard onToast={showToast} />

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 border px-4 py-2.5 font-mono text-xs ${
            toast.kind === 'ok'
              ? 'border-emerald-signal bg-obsidian text-emerald-bright'
              : 'border-crimson bg-obsidian text-crimson-bright'
          }`}
        >
          {toast.text}
        </div>
      )}
    </main>
  );
}
