'use client';

import type { SearchHit } from '@bos/contracts';

/** A search box over the given record types whose hits are picked instead of opened. */
export function RecordSearchPanel(_props: {
  types: readonly string[];
  label: string;
  onPick: (hit: SearchHit) => void;
}) {
  throw new Error('not implemented');
}
