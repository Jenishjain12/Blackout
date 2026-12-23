'use client';

import { getClientAuth } from '@/lib/firebase-client';
import { signInAnonymously } from 'firebase/auth';

export async function ensureAnonymousSession(): Promise<string> {
  const auth = getClientAuth();
  if (!auth) {
    throw new Error('Firebase client configuration is missing. Check .env.local.');
  }
  if (!auth.currentUser) {
    await signInAnonymously(auth);
  }
  if (!auth.currentUser) {
    throw new Error('Failed to establish anonymous player session.');
  }
  return auth.currentUser.getIdToken();
}

export async function getIdTokenOrNull(): Promise<string | null> {
  const auth = getClientAuth();
  if (!auth?.currentUser) return null;
  return auth.currentUser.getIdToken();
}

export interface ApiFetchError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;
  conflict?: boolean;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit & { requireAuth?: boolean; anonymousFallback?: boolean } = {}
): Promise<T> {
  const { requireAuth = false, anonymousFallback = false, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);
  if (!reqHeaders.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    reqHeaders.set('Content-Type', 'application/json');
  }

  if (requireAuth) {
    let token = await getIdTokenOrNull();
    if (!token && anonymousFallback) {
      token = await ensureAnonymousSession();
    }
    if (token) {
      reqHeaders.set('Authorization', `Bearer ${token}`);
    }
  }

  const res = await fetch(url, {
    ...rest,
    headers: reqHeaders,
    credentials: 'same-origin',
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(
      typeof data.error === 'string'
        ? data.error
        : typeof data.message === 'string'
          ? data.message
          : `Request failed (${res.status})`
    ) as ApiFetchError;
    err.status = res.status;
    err.code = typeof data.code === 'string' ? data.code : undefined;
    err.retryAfterSeconds =
      typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined;
    err.conflict = Boolean(data.conflict);
    throw err;
  }

  return data as T;
}
