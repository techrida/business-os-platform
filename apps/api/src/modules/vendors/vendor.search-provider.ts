import { parties, vendors } from '@bos/db';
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
      from: sql`${vendors} INNER JOIN ${parties} ON ${parties.tenantId} = ${vendors.tenantId} AND ${parties.id} = ${vendors.id}`,
      id: sql`${vendors.id}`,
      title: sql`${parties.legalName}`,
      subtitle: sql`${parties.panVatNo}`,
      status: sql`${vendors.status}`,
      columns: [parties.legalName, sql`NULL::text`, parties.panVatNo],
      reach: vendorVisibleWhere(principal.tenantId, principal, 'vendor.read'),
    }),
};
