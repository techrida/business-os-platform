// Sales orders in the global search (unit C06): the number, plus the customer's name for a caller who may read
// customers. A draft has no number yet and shows as "Draft".
import { salesOrders } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { customerNameOf, searchFragment, type SearchProvider } from '../search/search-provider';

export const SALES_ORDER_SEARCH: SearchProvider = {
  type: 'sales_order',
  label: 'Sales orders',
  permission: 'sales_order.read',
  listPath: '/sales-orders',
  link: (id) => `/sales-orders/${id}`,
  fragment: (q, principal) => {
    const customer = customerNameOf(principal, {
      tenantId: salesOrders.tenantId,
      customerId: salesOrders.customerPartyId,
    });
    return searchFragment({
      type: 'sales_order',
      q,
      from: sql`${salesOrders}${customer?.join ?? sql``}`,
      id: sql`${salesOrders.id}`,
      title: sql`coalesce(${salesOrders.number}, 'Draft')`,
      subtitle: customer?.name ?? sql`NULL`,
      status: sql`${salesOrders.status}`,
      columns: customer ? [salesOrders.number, customer.name] : [salesOrders.number],
      reach: scopeWhereFor(principal, salesOrders, 'sales_order.read'),
    });
  },
};
