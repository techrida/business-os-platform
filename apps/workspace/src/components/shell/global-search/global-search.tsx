'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { SearchInput } from '@/components/ui/search-input';

import { useShellControls, useShellView } from '../shell-state';
import styles from './global-search.module.css';
import { SearchResults } from './search-results';
import { useSearch } from './use-search';

const RESULTS_ID = 'global-search-results';

/** True when a `/` typed here is text, not the shortcut. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.matches('input, textarea, select') ||
    target.isContentEditable ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

/**
 * The header search box: finds records across types and still filters the sidebar menu. `/` (outside a text field)
 * and Ctrl+K or Cmd+K focus it; Enter opens the first hit; Escape closes the panel and keeps the text.
 */
export function GlobalSearch({ className }: { className?: string | undefined }) {
  // The menu filter is the box's text, so a sidebar link that clears the filter clears the box too.
  const text = useShellView('navQuery');
  const { setNavQuery } = useShellControls();
  const [panelOpen, setOpen] = useState(false);
  const open = panelOpen && text.trim() !== '';
  const [runId, setRunId] = useState(0);
  const state = useSearch(text, { runId });
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function close(clear: boolean) {
    setOpen(false);
    if (clear) setNavQuery('');
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const slash = event.key === '/' && !isTyping(event.target);
      const commandK = event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey);
      if (!slash && !commandK) return;
      event.preventDefault();
      inputRef.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function reopen() {
    if (!open && text.trim().length >= 2) {
      setOpen(true);
      setRunId((n) => n + 1);
    }
  }

  return (
    <div
      ref={rootRef}
      className={styles.root}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        // Chromium's default for Escape in a search input empties it; the text must stay.
        event.preventDefault();
        setOpen(false);
        inputRef.current?.focus();
      }}
    >
      <SearchInput
        ref={inputRef}
        aria-label="Search"
        placeholder="Search"
        wrapperClassName={className}
        aria-controls={`app-navigation ${RESULTS_ID}`}
        value={text}
        onChange={(event) => {
          const value = event.currentTarget.value;
          setNavQuery(value);
          setOpen(value.trim() !== '');
        }}
        onFocus={reopen}
        onClick={reopen}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            const first = state.kind === 'ready' ? state.result.groups[0]?.hits[0] : undefined;
            if (first === undefined) return;
            event.preventDefault();
            router.push(first.href);
            close(true);
          } else if (event.key === 'ArrowDown') {
            const link = rootRef.current?.querySelector<HTMLAnchorElement>(`#${RESULTS_ID} a`);
            if (link) {
              event.preventDefault();
              link.focus();
            }
          }
        }}
      />
      {open ? (
        <div className={styles.panel}>
          <SearchResults
            id={RESULTS_ID}
            state={state}
            text={text.trim()}
            onNavigate={() => close(true)}
          />
        </div>
      ) : null}
    </div>
  );
}
