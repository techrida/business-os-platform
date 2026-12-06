'use client';

import type { SearchResult } from '@bos/contracts';

export type SearchState =
  | { kind: 'idle' }
  | { kind: 'short' }
  | { kind: 'loading'; q: string }
  | { kind: 'ready'; result: SearchResult }
  | { kind: 'error'; message: string };

/** The search for `text` through `/api/search`, 150 ms after the last change; one character asks for more. */
export function useSearch(
  _text: string,
  _options?: { types?: readonly string[] | undefined; runId?: number | undefined },
): SearchState {
  throw new Error('not implemented');
}
