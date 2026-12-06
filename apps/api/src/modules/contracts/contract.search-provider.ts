// Contracts in the global search (unit C15): the number and title, plus the customer's name for a caller who may
// read customers.
import { contracts } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { customerNameOf, searchFragment, type SearchProvider } from '../search/search-provider';

export const CONTRACT_SEARCH: SearchProvider = {
  type: 'contract',
  label: 'Contracts',
  permission: 'contract.read',
  listPath: '/contracts',
  link: (id) => `/contracts/${id}`,
  fragment: (q, principal) => {
    const customer = customerNameOf(principal, {
      tenantId: contracts.tenantId,
      customerId: contracts.customerPartyId,
    });
    return searchFragment({
      type: 'contract',
      q,
      from: sql`${contracts}${customer?.join ?? sql``}`,
      id: sql`${contracts.id}`,
      title: sql`${contracts.number}`,
      // The customer's name when the caller may read that customer, else the contract's own title.
      subtitle: customer
        ? sql`COALESCE(${customer.name}, ${contracts.title})`
        : sql`${contracts.title}`,
      status: sql`${contracts.status}`,
      columns: customer
        ? [contracts.number, contracts.title, customer.name]
        : [contracts.number, contracts.title],
      reach: scopeWhereFor(principal, contracts, 'contract.read'),
    });
  },
};
