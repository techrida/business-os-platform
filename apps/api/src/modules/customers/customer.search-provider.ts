// Customers in the global search (unit C06): the list's search columns, merged customers left out.
import { customers } from '@bos/db';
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
      from: sql`${customers}`,
      id: sql`${customers.id}`,
      title: sql`${customers.legalName}`,
      subtitle: sql`${customers.number}`,
      status: sql`${customers.relationship}`,
      columns: [customers.legalName, customers.nameNorm, customers.number, customers.panVatNo],
      reach: and(customerVisibleWhere(principal, customers), isNull(customers.mergedIntoId)) as SQL,
    }),
};
