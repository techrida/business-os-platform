// What one record type gives the global search (unit C06): its group, the permission that shows the group, and the
// SELECT that finds its records. Modules register their provider with SearchService.registerProvider.
import { FUZZY_MIN_LENGTH, type Permission } from '@bos/contracts';
import { customers, parties } from '@bos/db';
import { or, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import {
  exactMatch,
  fuzzyMatch,
  similarity,
  type SearchColumn,
} from '../../platform/list/search-page';
import { customerVisibleWhere } from '../customers/customer-read-scope';

export interface SearchProvider {
  type: string;
  label: string;
  permission: Permission;
  listPath: string;
  link(id: string): string;
  /** Columns: type text, id uuid, title text, subtitle text, status text, rank real. */
  fragment(q: string, principal: Principal): SQL;
}

/** Builds one provider's SELECT with the six columns, matching exactly as the list search does. */
export function searchFragment(input: {
  type: string;
  q: string;
  /** FROM and JOIN clause, for example sql`${leads}`. */
  from: SQL;
  id: SQL;
  title: SQL;
  /** Text or NULL. */
  subtitle: SQL;
  /** Text or NULL. */
  status: SQL;
  /** What q is matched against. */
  columns: readonly SearchColumn[];
  /** The reach condition, including tenant and entity. */
  reach: SQL;
}): SQL {
  const { q, columns } = input;
  const exact = exactMatch(q, columns);
  const match = q.length >= FUZZY_MIN_LENGTH ? (or(exact, fuzzyMatch(q, columns)) as SQL) : exact;
  const rank = sql`(CASE WHEN ${exact} THEN 1.0 ELSE ${similarity(q, columns)} END)::real`;
  return sql`SELECT ${input.type}::text AS "type", ${input.id} AS "id", ${input.title}::text AS "title", ${input.subtitle}::text AS "subtitle", ${input.status}::text AS "status", ${rank} AS "rank" FROM ${input.from} WHERE ${input.reach} AND (${match})`;
}

/**
 * The customer's legal name for a record that points at a customer: shown and searched only for a customer the caller
 * may read. The reach sits in the LEFT JOIN, so a readable record whose customer is out of reach still appears,
 * without the name. `join` is the LEFT JOIN to append to the provider's FROM.
 */
export function customerNameOf(
  principal: Principal,
  record: { tenantId: SearchColumn; customerId: SearchColumn },
): { join: SQL; name: SQL } | undefined {
  if (!principal.grants.has('customer.read')) return undefined;
  return {
    join: sql` LEFT JOIN ${customers} ON ${customers.tenantId} = ${record.tenantId} AND ${customers.id} = ${record.customerId} AND ${customerVisibleWhere(principal, customers)} LEFT JOIN ${parties} ON ${parties.tenantId} = ${customers.tenantId} AND ${parties.id} = ${customers.id}`,
    name: sql`${parties.legalName}`,
  };
}
