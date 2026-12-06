'use client';

import type { SearchState } from './use-search';

/** The search panel's content: a status line, or the hits grouped by record type with a "See all" link each. */
export function SearchResults(_props: {
  state: SearchState;
  text: string;
  id: string;
  onNavigate: () => void;
}) {
  throw new Error('not implemented');
}
