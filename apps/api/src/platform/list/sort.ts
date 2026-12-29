import type { SortDirection } from '@bos/contracts';
import { asc, desc, type SQL, type SQLWrapper } from 'drizzle-orm';

/** An allowlisted sort key mapped to one Drizzle column or SQL expression. */
export type SortColumns<K extends string> = Readonly<Record<K, SQLWrapper>>;

/**
 * Builds the ORDER BY expressions for a list endpoint. Without `sort` the endpoint keeps its existing default
 * order; with a sort key the query schema has already restricted the key to the allowlist and this record maps it
 * to a Drizzle expression, so no user string reaches the SQL. `tieBreak` is appended so paging stays stable.
 */
export function sortOrder<K extends string>(
  sort: K | undefined,
  dir: SortDirection | undefined,
  columns: SortColumns<K>,
  tieBreak: SQLWrapper,
  fallback: readonly SQL[],
): SQL[] {
  if (sort === undefined) return [...fallback];
  const expression = columns[sort];
  return [dir === 'desc' ? desc(expression) : asc(expression), asc(tieBreak)];
}
