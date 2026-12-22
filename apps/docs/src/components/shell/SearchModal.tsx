'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ROLE_LABELS, type DocApp, type DocRole, type DocType } from '@/lib/docs-schema';
import type { SearchIndexEntry } from '@/lib/docs-store';
import { getCachedSearchIndex, loadSearchIndex } from '@/lib/search-client';
import styles from './shell.module.css';

export interface SearchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  searchIndex?: SearchIndexEntry[] | undefined;
  activeApp?: DocApp | undefined;
  instant?: boolean | undefined;
}

type ScopeFilter = 'all' | 'workspace' | 'portal-customer' | 'portal-vendor';
type TypeFilter = 'all' | DocType;

const SCOPE_CHIPS: Array<{ value: ScopeFilter; label: string }> = [
  { value: 'all', label: 'All apps' },
  { value: 'workspace', label: 'Workspace' },
  { value: 'portal-customer', label: 'Customer Portal' },
  { value: 'portal-vendor', label: 'Vendor Portal' },
];

const TYPE_CHIPS: Array<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: 'All types' },
  { value: 'overview', label: 'Overview' },
  { value: 'how-to', label: 'How-to' },
  { value: 'quickstart', label: 'Quickstart' },
  { value: 'portal', label: 'Portal' },
];

const TYPE_LABELS: Record<DocType, string> = {
  overview: 'Overview',
  'how-to': 'How-to',
  quickstart: 'Quickstart',
  portal: 'Portal',
  reference: 'Reference',
};

interface PreparedSearchEntry {
  entry: SearchIndexEntry;
  titleLower: string;
  shortLower: string;
  keywordsLower: string[];
  routeLower: string;
  descLower: string;
  moduleLower: string;
}

function isPortalApp(app: DocApp | undefined): app is 'portal-customer' | 'portal-vendor' {
  return app === 'portal-customer' || app === 'portal-vendor';
}

function scorePreparedEntry(item: PreparedSearchEntry, rawQuery: string, tokens: string[]): number {
  if (!rawQuery) return 1;
  const { entry, titleLower, shortLower, keywordsLower, routeLower, descLower, moduleLower } = item;

  let score = 0;

  if (titleLower === rawQuery) score += 160;
  else if (titleLower.includes(rawQuery)) score += 100;
  if (shortLower && shortLower.includes(rawQuery)) score += 60;
  if (keywordsLower.some((kw) => kw === rawQuery)) score += 90;
  else if (keywordsLower.some((kw) => kw.includes(rawQuery))) score += 50;
  if (routeLower && routeLower.includes(rawQuery)) score += 45;
  if (descLower.includes(rawQuery)) score += 24;

  let matchedTokens = 0;
  for (const token of tokens) {
    let hit = false;
    if (titleLower.includes(token)) {
      score += 36;
      hit = true;
    } else if (keywordsLower.some((kw) => kw.includes(token))) {
      score += 28;
      hit = true;
    } else if (moduleLower.includes(token)) {
      score += 18;
      hit = true;
    } else if (entry.searchText.includes(token)) {
      score += 12;
      hit = true;
    } else if (fuzzySubsequenceMatch(token, titleLower)) {
      score += 6;
      hit = true;
    }
    if (hit) matchedTokens += 1;
  }

  if (tokens.length > 0 && matchedTokens === 0) return 0;
  if (matchedTokens === tokens.length) score += 25;
  return score;
}

function fuzzySubsequenceMatch(needle: string, haystack: string): boolean {
  if (needle.length < 3) return false;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length;
}

function parseInitialScope(activeApp?: DocApp): ScopeFilter {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('app');
    if (param === 'portal-customer' || param === 'portal-vendor' || param === 'workspace') {
      return param;
    }
  }
  if (isPortalApp(activeApp)) return activeApp;
  return 'all';
}

export function SearchModal({
  open,
  onOpenChange,
  searchIndex: propSearchIndex,
  activeApp,
  instant = false,
}: SearchModalProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const urlSyncReadyRef = useRef(false);

  const [fetchedIndex, setFetchedIndex] = useState<SearchIndexEntry[]>(
    () => propSearchIndex ?? getCachedSearchIndex() ?? [],
  );
  const searchIndex = propSearchIndex ?? fetchedIndex;

  // Fetch cached /api/docs-search lazily on first modal open (zero RSC payload bloat).
  useEffect(() => {
    if (!open || propSearchIndex || fetchedIndex.length > 0) return;
    let cancelled = false;
    void loadSearchIndex().then((entries) => {
      if (!cancelled && entries.length > 0) setFetchedIndex(entries);
    });
    return () => {
      cancelled = true;
    };
  }, [open, propSearchIndex, fetchedIndex.length]);

  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ScopeFilter>(() => parseInitialScope(activeApp));
  const [docType, setDocType] = useState<TypeFilter>('all');
  const [role, setRole] = useState<'all' | DocRole>('all');
  const [activeIndex, setActiveIndex] = useState(0);

  // Sync URL query & default portal scoping once on each modal open transition.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const params = new URLSearchParams(window.location.search);
      const urlQuery = params.get('q');
      if (urlQuery !== null) {
        setQuery((prev) => (prev === '' ? urlQuery : prev));
      }
      const urlApp = params.get('app');
      if (urlApp === 'portal-customer' || urlApp === 'portal-vendor' || urlApp === 'workspace') {
        setScope(urlApp);
      } else if (isPortalApp(activeApp)) {
        setScope(activeApp);
      }
      setActiveIndex(0);
      urlSyncReadyRef.current = true;
      wasOpenRef.current = true;
    }
    if (!open) {
      wasOpenRef.current = false;
      urlSyncReadyRef.current = false;
    }
  }, [open, activeApp]);

  // Listen for custom open events (e.g., from /docs hero search input or suggestion chips).
  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ query?: string; app?: ScopeFilter }>;
      if (custom.detail?.query !== undefined) {
        setQuery(custom.detail.query);
      }
      if (custom.detail?.app !== undefined) {
        setScope(custom.detail.app);
      }
      onOpenChange(true);
    };
    window.addEventListener('bos-docs:open-search', handler);
    return () => window.removeEventListener('bos-docs:open-search', handler);
  }, [onOpenChange]);

  // Keep URL ?q= and ?app= synced instantaneously with no submit button.
  useEffect(() => {
    if (!open || !urlSyncReadyRef.current) return;
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      const trimmed = query.trim();
      if (trimmed) url.searchParams.set('q', trimmed);
      else url.searchParams.delete('q');

      if (scope !== 'all') url.searchParams.set('app', scope);
      else url.searchParams.delete('app');

      const nextRelative = `${url.pathname}${url.search}${url.hash}`;
      const currRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextRelative !== currRelative) {
        window.history.replaceState(null, '', nextRelative);
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [open, query, scope]);

  const availableRoles = useMemo(() => {
    const set = new Set<DocRole>();
    for (const entry of searchIndex) {
      for (const r of entry.roles) set.add(r);
    }
    return Array.from(set).sort((a, b) => ROLE_LABELS[a].localeCompare(ROLE_LABELS[b]));
  }, [searchIndex]);

  // Pre-normalize searchable fields once per index change for zero-lag keystroke filtering.
  const preparedIndex = useMemo<PreparedSearchEntry[]>(
    () =>
      searchIndex.map((entry) => ({
        entry,
        titleLower: entry.title.toLowerCase(),
        shortLower: (entry.shortTitle ?? '').toLowerCase(),
        keywordsLower: entry.keywords.map((k) => k.toLowerCase()),
        routeLower: (entry.appRoute ?? '').toLowerCase(),
        descLower: entry.description.toLowerCase(),
        moduleLower: entry.moduleLabel.toLowerCase(),
      })),
    [searchIndex],
  );

  const results = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const tokens = normalized ? normalized.split(/\s+/).filter(Boolean) : [];

    const filtered: Array<{ entry: SearchIndexEntry; score: number }> = [];
    for (const item of preparedIndex) {
      const { entry } = item;
      if (scope === 'workspace' && entry.app !== 'workspace' && entry.app !== 'shared') continue;
      if (scope === 'portal-customer' && entry.app !== 'portal-customer') continue;
      if (scope === 'portal-vendor' && entry.app !== 'portal-vendor') continue;
      if (docType !== 'all' && entry.type !== docType) continue;
      if (role !== 'all' && !entry.roles.includes(role) && !entry.roles.includes('all-staff'))
        continue;

      const score = scorePreparedEntry(item, normalized, tokens);
      if (score > 0) filtered.push({ entry, score });
    }

    filtered.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
    return filtered.slice(0, 24).map((item) => item.entry);
  }, [preparedIndex, query, scope, docType, role]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope, docType, role]);

  const navigateTo = useCallback(
    (entry: SearchIndexEntry) => {
      onOpenChange(false);
      router.push(entry.href);
    },
    [onOpenChange, router],
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev + 1) % results.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
      }
    } else if (event.key === 'Enter') {
      const selected = results[activeIndex];
      if (selected) {
        event.preventDefault();
        navigateTo(selected);
      }
    }
  };

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const hasFilters =
    scope !== 'all' || docType !== 'all' || role !== 'all' || query.trim().length > 0;

  const resetFilters = () => {
    setQuery('');
    setScope('all');
    setDocType('all');
    setRole('all');
    inputRef.current?.focus();
  };

  const activeEntry = results[activeIndex];
  const activeOptionId = activeEntry ? `docs-search-opt-${activeEntry.slug}` : undefined;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={styles.searchOverlay}
          data-instant={instant ? 'true' : undefined}
        />
        <Dialog.Content
          className={styles.searchDialog}
          aria-label="Search documentation"
          data-instant={instant ? 'true' : undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <Dialog.Title className="sr-only">Search Business OS documentation</Dialog.Title>
          <Dialog.Description className="sr-only">
            Instant search across guides, module overviews, role quickstarts, and portal
            documentation.
          </Dialog.Description>

          <div className={styles.searchInputRow}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
              className={styles.searchInputIcon}
            >
              <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
              <path
                d="M13.5 13.5L17 17"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
            <input
              ref={inputRef}
              type="search"
              role="combobox"
              aria-expanded={open}
              aria-controls="docs-search-results"
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Search tasks, modules, or synonyms (PAN, BS date, GRN, bill)…"
              className={styles.searchInput}
              aria-label="Search documentation"
              autoComplete="off"
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className={styles.searchClearButton}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M4 4L12 12M12 4L4 12"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
            <span className={styles.searchEscHint}>Esc</span>
          </div>

          <div className={styles.searchFilters}>
            <div className={styles.filterRow} role="group" aria-label="Filter by app scope">
              {SCOPE_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  className={`${styles.filterChip} ${scope === chip.value ? styles.filterChipActive : ''}`}
                  aria-pressed={scope === chip.value}
                  onClick={() => setScope(chip.value)}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className={styles.filterRow} role="group" aria-label="Filter by doc type and role">
              {TYPE_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  className={`${styles.filterChip} ${docType === chip.value ? styles.filterChipActive : ''}`}
                  aria-pressed={docType === chip.value}
                  onClick={() => setDocType(chip.value)}
                >
                  {chip.label}
                </button>
              ))}

              {availableRoles.length > 0 && (
                <select
                  aria-label="Filter by role"
                  className={styles.roleSelect}
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'all' | DocRole)}
                >
                  <option value="all">All roles</option>
                  {availableRoles.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div
            ref={listRef}
            id="docs-search-results"
            className={styles.searchResults}
            role="listbox"
            aria-label="Search results"
          >
            {results.length === 0 ? (
              <div className={styles.searchEmpty}>
                <span className={styles.searchEmptyIcon} aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                    <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
                    <path
                      d="M13.5 13.5L17 17"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                    />
                  </svg>
                </span>
                <span className={styles.searchEmptyTitle}>No matching guides</span>
                <p className={styles.searchEmptyText}>
                  {hasFilters
                    ? 'Try a different keyword (like lead, quotation, invoice, or GRN) or clear the active filters.'
                    : 'No documentation articles have been published yet.'}
                </p>
                {hasFilters && (
                  <button type="button" className={styles.searchResetBtn} onClick={resetFilters}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              results.map((entry, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={entry.slug}
                    id={`docs-search-opt-${entry.slug}`}
                    type="button"
                    data-idx={idx}
                    role="option"
                    aria-selected={isActive}
                    className={`${styles.searchResultItem} ${isActive ? styles.searchResultItemActive : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => navigateTo(entry)}
                  >
                    <div className={styles.searchResultTop}>
                      <span className={styles.searchResultTitle}>{entry.title}</span>
                      <span className={styles.searchResultBadges}>
                        <span
                          className={`${styles.searchBadge} ${
                            entry.type === 'how-to'
                              ? styles.searchBadgeInfo
                              : entry.type === 'portal'
                                ? styles.searchBadgeWarn
                                : ''
                          }`}
                        >
                          {TYPE_LABELS[entry.type]}
                        </span>
                      </span>
                    </div>
                    <span className={styles.searchResultDesc}>{entry.description}</span>
                    <span className={styles.searchResultMeta}>
                      {entry.moduleLabel}
                      {entry.estimatedMinutes ? ` · ${entry.estimatedMinutes} min` : ''}
                      {entry.appRoute ? ` · ${entry.appRoute}` : ''}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className={styles.searchFooter}>
            <div className={styles.searchFooterHints}>
              <span>↑↓ Navigate</span>
              <span>↵ Open</span>
              <span>Esc Close</span>
            </div>
            <span>
              {results.length} {results.length === 1 ? 'result' : 'results'}
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
