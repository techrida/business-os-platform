import { parties, purchaseOrders, purchaseRequests } from '@bos/db';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../../search/search-provider';
import { holdsPoRead, poReadWhere } from './po-read-access';

export const purchaseOrderSearchProvider: SearchProvider = {
  type: 'purchase_order',
  label: 'Purchase orders',
  permission: 'procurement.pr.read',
  listPath: '/procurement/orders',
  link: (id) => `/procurement/orders/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'purchase_order',
      q,
      from: sql`${purchaseOrders}
        INNER JOIN ${purchaseRequests}
          ON ${purchaseRequests.tenantId} = ${purchaseOrders.tenantId}
          AND ${purchaseRequests.id} = ${purchaseOrders.purchaseRequestId}
        LEFT JOIN ${parties} ON ${parties.tenantId} = ${purchaseOrders.tenantId}
          AND ${parties.id} = ${purchaseOrders.vendorId}`,
      id: sql`${purchaseOrders.id}`,
      title: sql`${purchaseOrders.number}`,
      subtitle: sql`${parties.legalName}`,
      status: sql`${purchaseOrders.status}`,
      columns: [purchaseOrders.number, parties.legalName],
      reach: and(
        eq(purchaseOrders.tenantId, principal.tenantId),
        eq(purchaseOrders.organizationId, principal.organizationId),
        holdsPoRead(principal) ? poReadWhere(principal) : sql`false`,
      ) as SQL,
    }),
};
