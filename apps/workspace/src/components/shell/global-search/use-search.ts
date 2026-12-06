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
  const [state, setState] = useState<SearchState>({ kind: 'idle' });

  useEffect(() => {
    if (q === '') {
      setState({ kind: 'idle' });
      return undefined;
    }
    if (q.length < 2) {
      setState({ kind: 'short' });
      return undefined;
    }
    if (types === '') {
      // A picker with no record types finds nothing; omitting `types` would search every type.
      setState({ kind: 'ready', result: { q, groups: [] } });
      return undefined;
    }
    setState({ kind: 'loading', q });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q });
      if (types !== undefined) params.set('types', types);
      fetch(`/api/search?${params.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          const body: unknown = res.ok ? await res.json() : undefined;
          if (controller.signal.aborted) return;
          if (!isResult(body)) {
            setState({ kind: 'error', message: UNAVAILABLE });
          } else if (body.q === q) {
            setState({ kind: 'ready', result: body });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ kind: 'error', message: UNAVAILABLE });
        });
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, types, runId]);

  return state;
}
