// Payments in the global search (unit C06): the payment list's search columns (number, payer, bank reference).
import { parties, payments } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { searchFragment, type SearchProvider } from '../search/search-provider';

export const PAYMENT_SEARCH: SearchProvider = {
  type: 'payment',
  label: 'Payments',
  permission: 'payment.read',
  listPath: '/payments',
  link: (id) => `/payments/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'payment',
      q,
      from: sql`${payments} LEFT JOIN ${parties} ON ${parties.tenantId} = ${payments.tenantId} AND ${parties.id} = ${payments.customerPartyId}`,
      id: sql`${payments.id}`,
      title: sql`coalesce(${payments.number}, 'Payment')`,
      subtitle: sql`${parties.legalName}`,
      status: sql`${payments.status}`,
      columns: [payments.number, parties.legalName, payments.bankReference],
      reach: scopeWhereFor(principal, payments, 'payment.read'),
    }),
};
