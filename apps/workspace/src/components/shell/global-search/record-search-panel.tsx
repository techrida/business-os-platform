'use client';

import type { SearchHit } from '@bos/contracts';
import { useId, useState } from 'react';

import { SearchInput } from '@/components/ui/search-input';

import { SearchResults } from './search-results';
import { useSearch } from './use-search';

/** A search box over the given record types whose hits are picked instead of opened. */
export function RecordSearchPanel({
  types,
  label,
  onPick,
}: {
  types: readonly string[];
  label: string;
  onPick: (hit: SearchHit) => void;
}) {
  const [text, setText] = useState('');
  const state = useSearch(text, { types });
  const resultsId = useId();
  return (
    <div>
      <SearchInput
        aria-label={label}
        aria-controls={resultsId}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      {text.trim() !== '' ? (
        <SearchResults
          id={resultsId}
          state={state}
          text={text.trim()}
          onNavigate={() => setText('')}
          onPick={onPick}
        />
      ) : null}
    </div>
  );
}
