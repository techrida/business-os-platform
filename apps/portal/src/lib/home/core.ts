import 'server-only';

// Platform's portal to-do sources. Only Platform units edit this file.
import type { PortalInvoiceListItem } from '@bos/contracts';

import type { PortalTodoSource } from './types';

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export function invoiceTitle(_i: PortalInvoiceListItem, _today: string): string {
  return notImplemented();
}

export function rfqTitle(_number: string, _n: number): string {
  return notImplemented();
}

export const CORE_PORTAL_TODOS: readonly PortalTodoSource[] = [
  { id: 'core.quotations-to-answer', audience: 'customer', load: async () => notImplemented() },
  { id: 'core.invoices-due', audience: 'customer', load: async () => notImplemented() },
  {
    id: 'core.change-requests-to-approve',
    audience: 'customer',
    adminOnly: true,
    load: async () => notImplemented(),
  },
  {
    id: 'core.uat-to-sign',
    audience: 'customer',
    adminOnly: true,
    load: async () => notImplemented(),
  },
  { id: 'core.rfqs-open', audience: 'vendor', load: async () => notImplemented() },
  { id: 'core.bills-status', audience: 'vendor', load: async () => notImplemented() },
];
