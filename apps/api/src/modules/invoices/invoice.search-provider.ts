// Invoices in the global search (unit C06): the number, plus the customer's name for a caller who may read
// customers. A draft has no number yet and shows as "Draft".
import { invoices } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { customerNameOf, searchFragment, type SearchProvider } from '../search/search-provider';

export const INVOICE_SEARCH: SearchProvider = {
  type: 'invoice',
  label: 'Invoices',
  permission: 'invoice.read',
  listPath: '/invoices',
  link: (id) => `/invoices/${id}`,
  fragment: (q, principal) => {
    const customer = customerNameOf(principal, {
      tenantId: invoices.tenantId,
      customerId: invoices.customerPartyId,
    });
    return searchFragment({
      type: 'invoice',
      q,
      from: sql`${invoices}${customer?.join ?? sql``}`,
      id: sql`${invoices.id}`,
      title: sql`coalesce(${invoices.number}, 'Draft')`,
      subtitle: customer?.name ?? sql`NULL`,
      status: sql`${invoices.status}`,
      columns: customer ? [invoices.number, customer.name] : [invoices.number],
      reach: scopeWhereFor(principal, invoices, 'invoice.read'),
    });
  },
};
