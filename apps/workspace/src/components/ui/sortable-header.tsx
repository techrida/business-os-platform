import type { SortDirection } from '@bos/contracts';
import Link from 'next/link';

import { hrefWith, type RawParams } from '@/lib/list-params';

import styles from './sortable-header.module.css';
import { Th } from './table';

/** The next sort state a click on `sortKey` produces: unsorted -> ascending, ascending -> descending, descending -> ascending. */
export function nextSort(
  activeKey: string | undefined,
  activeDir: SortDirection,
  sortKey: string,
): { key: string; dir: SortDirection } {
  if (activeKey !== sortKey) return { key: sortKey, dir: 'asc' };
  return { key: sortKey, dir: activeDir === 'asc' ? 'desc' : 'asc' };
}

function SortIcon({ direction }: { direction: SortDirection | null }) {
  const className = [styles.icon, direction !== null ? styles.iconActive : undefined]
    .filter(Boolean)
    .join(' ');
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {direction === 'asc' ? (
        <path d="m6 15 6-6 6 6" />
      ) : direction === 'desc' ? (
        <path d="m6 9 6 6 6-6" />
      ) : (
        <>
          <path d="m7 10 5-4 5 4" />
          <path d="m7 14 5 4 5-4" />
        </>
      )}
    </svg>
  );
}

/**
 * A sortable table header: a `<th>` with `aria-sort`, holding a link that writes `?sort=<key>&dir=<asc|desc>` into
 * the current URL. Every other query param survives and `page`/`offset` are reset to the first page. The link
 * toggles unsorted -> ascending -> descending -> ascending.
 */
export function SortableHeader({
  label,
  sortKey,
  sort,
  dir = 'asc',
  pathname,
  params,
  align = 'start',
  pinned = false,
  className,
}: {
  label: string;
  /** The allowlisted API sort key this column sorts by. */
  sortKey: string;
  /** The sort key currently in the URL, when any. */
  sort?: string | undefined;
  dir?: SortDirection | undefined;
  pathname: string;
  params: RawParams;
  align?: 'start' | 'end';
  pinned?: boolean;
  className?: string | undefined;
}) {
  const active = sort === sortKey;
  const direction = dir === 'desc' ? 'desc' : 'asc';
  const ariaSort = active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
  const next = nextSort(sort, direction, sortKey);
  const href = hrefWith(pathname, params, {
    sort: next.key,
    dir: next.dir,
    page: undefined,
    offset: undefined,
  });
  const nextLabel = next.dir === 'asc' ? 'ascending' : 'descending';

  return (
    <Th aria-sort={ariaSort} align={align} pinned={pinned} className={className}>
      <Link href={href} className={styles.button} aria-label={`Sort by ${label}, ${nextLabel}`}>
        <span>{label}</span>
        <SortIcon direction={active ? direction : null} />
      </Link>
    </Th>
  );
}
