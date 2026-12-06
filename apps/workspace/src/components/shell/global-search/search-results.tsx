'use client';

import type { SearchHit } from '@bos/contracts';
import Link from 'next/link';
import { useId } from 'react';

import styles from './global-search.module.css';
import type { SearchState } from './use-search';

/** `partially_paid` becomes `Partially paid`. The same rule as crm/format.ts `sentence`, which the shell cannot import:
 * it pulls the contracts root into every page (lint/client-contracts-imports.test.ts). */
function sentence(key: string): string {
  const s = key.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The search panel's content: a status line, or the hits grouped by record type with a "See all" link each. With
 * `onPick`, a hit is handed back instead of opened.
 */
export function SearchResults({
  state,
  text,
  id,
  onNavigate,
  onPick,
}: {
  state: SearchState;
  text: string;
  id: string;
  onNavigate: () => void;
  onPick?: ((hit: SearchHit) => void) | undefined;
}) {
  const headingId = useId();
  return (
    <div id={id} role="region" aria-label="Search results" className={styles.results}>
      {state.kind === 'short' ? <p role="status">Type at least 2 characters.</p> : null}
      {state.kind === 'loading' ? <p role="status">Searching…</p> : null}
      {state.kind === 'error' ? <p role="alert">{state.message}</p> : null}
      {state.kind === 'ready' && state.result.groups.length === 0 ? (
        <p role="status">No results for &quot;{text}&quot;.</p>
      ) : null}
      {state.kind === 'ready'
        ? state.result.groups.map((group) => (
            <section
              key={group.type}
              aria-labelledby={`${headingId}-${group.type}`}
              className={styles.group}
            >
              <h3 id={`${headingId}-${group.type}`} className={styles.heading}>
                {group.label}
              </h3>
              <ul className={styles.hits}>
                {group.hits.map((hit) => (
                  <li key={hit.id}>
                    <Link
                      href={hit.href}
                      className={styles.hit}
                      onClick={(event) => {
                        if (onPick) {
                          event.preventDefault();
                          onPick(hit);
                        } else {
                          onNavigate();
                        }
                      }}
                    >
                      <span className={styles.title}>{hit.title}</span>
                      {hit.subtitle !== null || hit.status !== null ? (
                        <span className={styles.meta}>
                          {[hit.subtitle, hit.status === null ? null : sentence(hit.status)]
                            .filter((part) => part !== null)
                            .join(' · ')}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href={group.listHref} className={styles.seeAll} onClick={onNavigate}>
                See all in {group.label}
              </Link>
            </section>
          ))
        : null}
    </div>
  );
}
