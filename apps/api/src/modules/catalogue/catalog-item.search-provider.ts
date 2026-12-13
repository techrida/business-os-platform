// Catalogue items in the global search (unit S25): code and name of every item of the tenant, retired ones included
// with their status, so Procurement can find an item it may no longer choose (plan/units/S25.md section 8e).
import { catalogItems } from '@bos/db';
import { eq, sql } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../search/search-provider';

export const catalogItemSearchProvider: SearchProvider = {
  type: 'catalog_item',
  label: 'Items',
  permission: 'catalogue.read',
  listPath: '/inventory/items',
  link: (id) => `/inventory/items/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'catalog_item',
      q,
      from: sql`${catalogItems}`,
      id: sql`${catalogItems.id}`,
      title: sql`${catalogItems.name}`,
      subtitle: sql`${catalogItems.code}`,
      status: sql`${catalogItems.status}`,
      columns: [catalogItems.code, catalogItems.name],
      // The table has no entity column, so the reach is the tenant only.
      reach: eq(catalogItems.tenantId, principal.tenantId),
    }),
};
