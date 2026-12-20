import type { NavGroupId } from './types';

export interface MenuOrderRow {
  group: NavGroupId;
  ids: readonly string[];
}

/** The sidebar, top to bottom: each group and the ids of its entries in screen order. */
export const MENU_ORDER: readonly MenuOrderRow[] = [
  { group: 'overview', ids: ['core.overview'] },
  {
    group: 'work',
    ids: [
      'core.inbox',
      'core.memos',
      'core.timesheets',
      'people.attendance',
      'people.leave',
      'people.expenses',
      'people.my-record',
    ],
  },
  {
    group: 'crm',
    ids: [
      'core.customers',
      'core.parties',
      'core.leads',
      'core.opportunities',
      'core.quotations',
      'commercial.contracts',
      'core.activities',
    ],
  },
  { group: 'sales', ids: ['core.sales-orders', 'core.invoices', 'core.receivables'] },
  {
    group: 'purchasing',
    ids: [
      'core.purchase-requests',
      'core.rfqs',
      'core.purchase-orders',
      'core.bills',
      'core.vendors',
    ],
  },
  {
    group: 'inventory',
    ids: [
      'supply.stock',
      'core.receiving',
      'supply.delivery-orders',
      'supply.stock-tasks',
      'supply.items',
    ],
  },
  { group: 'projects', ids: ['core.handovers', 'core.projects'] },
  { group: 'people', ids: ['people.employees', 'people.performance', 'people.payroll'] },
  {
    group: 'finance',
    ids: [
      'core.payments',
      'finance.bank',
      'finance.ledger',
      'core.tax',
      'finance.assets',
      'finance.period-close',
    ],
  },
  { group: 'insights', ids: ['commercial.reports', 'core.lost-deals'] },
  { group: 'system', ids: ['core.settings'] },
];
