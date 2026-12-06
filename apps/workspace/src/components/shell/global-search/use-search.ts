'use client';

import type { SearchResult } from '@bos/contracts';
import { useEffect, useState } from 'react';

export type SearchState =
  | { kind: 'idle' }
  | { kind: 'short' }
  | { kind: 'loading'; q: string }
  | { kind: 'ready'; result: SearchResult }
  | { kind: 'error'; message: string };

const WAIT_MS = 150;
const UNAVAILABLE = 'Search is not available right now. Try again.';

/** A plain shape check: the contracts' zod schema stays out of the browser bundle (kernel-ui.ts). */
function isResult(body: unknown): body is SearchResult {
  if (typeof body !== 'object' || body === null) return false;
  const { q, groups } = body as { q?: unknown; groups?: unknown };
  return typeof q === 'string' && Array.isArray(groups);
}

/**
 * The search for `text` through `/api/search`, 150 ms after the last change. One character asks for more and fetches
 * nothing. Each change aborts the request before it; a reply for older text is ignored. A new `runId` fetches the
 * same text again.
 */
export function useSearch(
  text: string,
  options?: { types?: readonly string[] | undefined; runId?: number | undefined },
): SearchState {
  // The Route Handler cuts the text at 100 characters; cut it the same way so the reply's q matches.
  const q = text.trim().slice(0, 100);
  const types = options?.types?.join(',');
  const runId = options?.runId;
  const key = `${runId ?? 0}|${types ?? '*'}|${q}`;
  // A picker with no record types finds nothing; omitting `types` would search every type.
  const fetches = q.length >= 2 && types !== '';
  const [settled, setSettled] = useState<{ key: string; state: SearchState } | null>(null);

  useEffect(() => {
    if (!fetches) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q });
      if (types !== undefined) params.set('types', types);
      fetch(`/api/search?${params.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          const body: unknown = res.ok ? await res.json() : undefined;
          if (controller.signal.aborted) return;
          if (!isResult(body)) {
            setSettled({ key, state: { kind: 'error', message: UNAVAILABLE } });
          } else if (body.q === q) {
            setSettled({ key, state: { kind: 'ready', result: body } });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSettled({ key, state: { kind: 'error', message: UNAVAILABLE } });
          }
        });
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetches, key, q, types]);

  if (q === '') return { kind: 'idle' };
  if (q.length < 2) return { kind: 'short' };
  if (!fetches) return { kind: 'ready', result: { q, groups: [] } };
  return settled?.key === key ? settled.state : { kind: 'loading', q };
}
