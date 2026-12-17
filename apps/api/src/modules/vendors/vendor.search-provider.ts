import { vendors } from '@bos/db';
import { sql } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../search/search-provider';
import { vendorVisibleWhere } from './vendors.queries';

export const vendorSearchProvider: SearchProvider = {
  type: 'vendor',
  label: 'Vendors',
  permission: 'vendor.read',
  listPath: '/vendors',
  link: (id) => `/vendors/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'vendor',
      q,
      from: sql`${vendors}`,
      id: sql`${vendors.id}`,
      title: sql`${vendors.legalName}`,
      subtitle: sql`${vendors.pan}`,
      status: sql`${vendors.status}`,
      columns: [vendors.legalName, sql`NULL::text`, vendors.pan],
      reach: vendorVisibleWhere(principal.tenantId, principal, 'vendor.read'),
    }),
};
