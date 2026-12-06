// Opportunities in the global search (unit C06): name and number, plus the customer's name for a caller who may
// read customers (as the opportunity list searches).
import { opportunities } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { customerNameOf, searchFragment, type SearchProvider } from '../search/search-provider';

export const OPPORTUNITY_SEARCH: SearchProvider = {
  type: 'opportunity',
  label: 'Opportunities',
  permission: 'crm.opportunity.read',
  listPath: '/opportunities',
  link: (id) => `/opportunities/${id}`,
  fragment: (q, principal) => {
    const customer = customerNameOf(principal, {
      tenantId: opportunities.tenantId,
      customerId: opportunities.customerId,
    });
    return searchFragment({
      type: 'opportunity',
      q,
      from: sql`${opportunities}${customer?.join ?? sql``}`,
      id: sql`${opportunities.id}`,
      title: sql`${opportunities.name}`,
      subtitle: customer?.name ?? sql`${opportunities.number}`,
      status: sql`${opportunities.stage}`,
      columns: customer
        ? [opportunities.name, opportunities.number, customer.name]
        : [opportunities.name, opportunities.number],
      reach: scopeWhereFor(principal, opportunities, 'crm.opportunity.read'),
    });
  },
};
