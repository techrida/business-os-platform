// Customers in the global search (unit C06): the list's search columns on the unified party, merged out.
import { customers, parties } from '@bos/db';
import { and, isNull, sql, type SQL } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../search/search-provider';
import { customerVisibleWhere } from './customer-read-scope';

export const CUSTOMER_SEARCH: SearchProvider = {
  type: 'customer',
  label: 'Customers',
  permission: 'customer.read',
  listPath: '/customers',
  link: (id) => `/customers/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'customer',
      q,
      from: sql`${customers} INNER JOIN ${parties} ON ${parties.tenantId} = ${customers.tenantId} AND ${parties.id} = ${customers.id}`,
      id: sql`${customers.id}`,
      title: sql`${parties.legalName}`,
      subtitle: sql`${parties.code}`,
      status: sql`${customers.relationship}`,
      columns: [parties.legalName, parties.code, parties.panVatNo],
      reach: and(customerVisibleWhere(principal, customers), isNull(customers.mergedIntoId)) as SQL,
    }),
};
