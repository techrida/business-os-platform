// What one record type gives the global search (unit C06): its group, the permission that shows the group, and the
// SELECT that finds its records. Modules register their provider with SearchService.registerProvider.
import type { Permission } from '@bos/contracts';
import { customers } from '@bos/db';
import { sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { SearchColumn } from '../../platform/list/search-page';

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
export function searchFragment(_input: {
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
  throw new Error('not implemented');
}

/**
 * The customer's legal name for a record that points at a customer: shown and searched only by a caller who may read
 * customers, as the opportunity list does. `join` is the LEFT JOIN to append to the provider's FROM.
 */
export function customerNameOf(
  principal: Principal,
  record: { tenantId: SearchColumn; customerId: SearchColumn },
): { join: SQL; name: SQL } | undefined {
  if (!principal.grants.has('customer.read')) return undefined;
  return {
    join: sql` LEFT JOIN ${customers} ON ${customers.tenantId} = ${record.tenantId} AND ${customers.id} = ${record.customerId}`,
    name: sql`${customers.legalName}`,
  };
}
