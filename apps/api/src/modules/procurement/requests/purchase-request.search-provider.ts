import { purchaseRequests } from '@bos/db';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../../search/search-provider';
import { purchaseRequestScopeWhere } from './purchase-requests.service';

export const purchaseRequestSearchProvider: SearchProvider = {
  type: 'purchase_request',
  label: 'Purchase requests',
  permission: 'procurement.pr.read',
  listPath: '/procurement/requests',
  link: (id) => `/procurement/requests/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'purchase_request',
      q,
      from: sql`${purchaseRequests}`,
      id: sql`${purchaseRequests.id}`,
      title: sql`coalesce(${purchaseRequests.number}, 'Draft')`,
      subtitle: sql`left(${purchaseRequests.justification}, 80)`,
      status: sql`${purchaseRequests.status}`,
      columns: [purchaseRequests.number, purchaseRequests.justification],
      reach: and(
        eq(purchaseRequests.tenantId, principal.tenantId),
        eq(purchaseRequests.organizationId, principal.organizationId),
        purchaseRequestScopeWhere(principal, 'procurement.pr.read'),
      ) as SQL,
    }),
};
