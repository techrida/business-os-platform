// Quotations in the global search (unit C06): the number on the current version, plus the customer's name for a
// caller who may read customers.
import { quotations, quotationVersions } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { customerNameOf, searchFragment, type SearchProvider } from '../search/search-provider';

export const QUOTATION_SEARCH: SearchProvider = {
  type: 'quotation',
  label: 'Quotations',
  permission: 'quotation.read',
  listPath: '/quotations',
  link: (id) => `/quotations/${id}`,
  fragment: (q, principal) => {
    const customer = customerNameOf(principal, {
      tenantId: quotations.tenantId,
      customerId: quotations.customerPartyId,
    });
    return searchFragment({
      type: 'quotation',
      q,
      from: sql`${quotations} JOIN ${quotationVersions} ON ${quotationVersions.tenantId} = ${quotations.tenantId} AND ${quotationVersions.id} = ${quotations.currentVersionId}${customer?.join ?? sql``}`,
      id: sql`${quotations.id}`,
      title: sql`${quotations.number}`,
      subtitle: customer?.name ?? sql`NULL`,
      status: sql`${quotationVersions.status}`,
      columns: customer ? [quotations.number, customer.name] : [quotations.number],
      reach: scopeWhereFor(principal, quotations, 'quotation.read'),
    });
  },
};
