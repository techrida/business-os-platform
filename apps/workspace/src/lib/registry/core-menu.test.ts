import { describe, expect, it } from 'vitest';

import { ownsPath, visibleGroups } from '@/lib/nav';

import { CORE_NAV, CORE_NAV_TABS } from './core';
import { NAV_GROUP_DEFS } from './groups';

describe('core menu', () => {
  it('has eleven groups in screen order with the new labels', () => {
    expect(NAV_GROUP_DEFS.map((g) => [g.id, g.label])).toEqual([
      ['overview', 'Overview'],
      ['work', 'Work'],
      ['crm', 'CRM'],
      ['sales', 'Sales'],
      ['purchasing', 'Purchasing'],
      ['inventory', 'Inventory'],
      ['projects', 'Projects'],
      ['people', 'People'],
      ['finance', 'Finance'],
      ['insights', 'Insights'],
      ['system', 'System'],
    ]);
  });

  it.each([
    ['core.overview', 'overview', 'Overview', '/'],
    ['core.inbox', 'work', 'Inbox', '/inbox'],
    ['core.memos', 'work', 'Memos', '/memos'],
    ['core.timesheets', 'work', 'Timesheets', '/timesheets'],
    ['core.customers', 'crm', 'Customers', '/customers'],
    ['core.leads', 'crm', 'Leads', '/leads'],
    ['core.opportunities', 'crm', 'Opportunities', '/opportunities'],
    ['core.quotations', 'crm', 'Quotations', '/quotations'],
    ['core.activities', 'crm', 'Activities', '/activities'],
    ['core.sales-orders', 'sales', 'Sales orders', '/sales-orders'],
    ['core.invoices', 'sales', 'Invoices', '/invoices'],
    ['core.receivables', 'sales', 'Receivables', '/receivables/aging'],
    ['core.purchase-requests', 'purchasing', 'Purchase requests', '/procurement/requests'],
    ['core.rfqs', 'purchasing', 'RFQs', '/procurement/rfqs'],
    ['core.purchase-orders', 'purchasing', 'Purchase orders', '/procurement/orders'],
    ['core.bills', 'purchasing', 'Bills', '/payables/bills'],
    ['core.vendors', 'purchasing', 'Vendors', '/vendors'],
    ['core.receiving', 'inventory', 'Receiving', '/procurement/receipts'],
    ['core.handovers', 'projects', 'Handovers', '/handovers'],
    ['core.projects', 'projects', 'Projects', '/projects'],
    ['core.payments', 'finance', 'Payments', '/payments'],
    ['core.tax', 'finance', 'Tax', '/invoices/vat-register'],
    ['core.lost-deals', 'insights', 'Lost deals', '/reports/lost-deals'],
    ['core.settings', 'system', 'Settings', '/settings'],
  ])(
    'keeps every core entry in its group with its label and address (%s)',
    (id, group, label, href) => {
      const entry = CORE_NAV.find((e) => e.id === id);
      expect(entry, id).toBeDefined();
      expect([entry?.group, entry?.label, entry?.href]).toEqual([group, label, href]);
    },
  );

  it('drops the entries that became tabs or had no page', () => {
    const ids = CORE_NAV.map((e) => e.id);
    for (const gone of [
      'core.verification',
      'core.sales-vat-register',
      'core.bill-inbox',
      'core.payment-requests',
      'core.purchase-vat-register',
      'core.contacts',
      'core.sales-pipeline',
      'core.recurring-invoices',
      'core.payment-methods',
      'core.help',
    ]) {
      expect(ids, gone).not.toContain(gone);
    }
    expect(CORE_NAV).toHaveLength(24);
  });

  it('declares the ten hub tabs', () => {
    expect(CORE_NAV_TABS).toEqual([
      {
        id: 'core.customers.list',
        entry: 'core.customers',
        label: 'Customers',
        href: '/customers',
        order: 10,
        permission: 'customer.read',
        ready: true,
      },
      {
        id: 'core.customers.verification',
        entry: 'core.customers',
        label: 'Verification',
        href: '/customers/verification',
        order: 20,
        permission: 'verification.read',
        ready: true,
      },
      {
        id: 'core.vendors.list',
        entry: 'core.vendors',
        label: 'Vendors',
        href: '/vendors',
        order: 10,
        permission: 'vendor.read',
        ready: true,
      },
      {
        id: 'core.vendors.verification',
        entry: 'core.vendors',
        label: 'Verification',
        href: '/vendors/verification',
        order: 20,
        permission: 'verification.read',
        ready: true,
      },
      {
        id: 'core.bills.inbox',
        entry: 'core.bills',
        label: 'Bill inbox',
        href: '/payables/inbox',
        order: 10,
        permission: 'payables.bill.enter',
        ready: true,
      },
      {
        id: 'core.bills.list',
        entry: 'core.bills',
        label: 'Bills',
        href: '/payables/bills',
        order: 20,
        permission: 'payables.bill.read',
        ready: true,
      },
      {
        id: 'core.payments.receipts',
        entry: 'core.payments',
        label: 'Customer receipts',
        href: '/payments',
        order: 10,
        permission: 'payment.read',
        ready: true,
      },
      {
        id: 'core.payments.requests',
        entry: 'core.payments',
        label: 'Payment requests',
        href: '/payables/payment-requests',
        order: 40,
        permission: 'payables.payment.request',
        ready: true,
      },
      {
        id: 'core.tax.sales-vat',
        entry: 'core.tax',
        label: 'Sales VAT',
        href: '/invoices/vat-register',
        order: 10,
        permission: 'vat.sales.read',
        ready: true,
      },
      {
        id: 'core.tax.purchase-vat',
        entry: 'core.tax',
        label: 'Purchase VAT',
        href: '/payables/vat-register',
        order: 20,
        permission: 'payables.vat_register.read',
        ready: true,
      },
    ]);
  });

  it('shows a hub only to a person who may open one of its tabs and links it to the first one', () => {
    const itemsOf = (groupId: string, can: (permission: string) => boolean) =>
      visibleGroups(false, can)
        .find((g) => g.id === groupId)
        ?.items.map((i) => [i.label, i.href]);
    const finance = (can: (permission: string) => boolean) => itemsOf('finance', can);

    expect(finance((p) => p === 'payables.payment.request')).toEqual([
      ['Payments', '/payables/payment-requests'],
    ]);
    expect(finance((p) => p === 'payables.vat_register.read')).toEqual([
      ['Tax', '/payables/vat-register'],
    ]);
    expect(finance(() => false)).toBeUndefined();
    expect(itemsOf('purchasing', (p) => p === 'payables.bill.enter')).toContainEqual([
      'Bills',
      '/payables/inbox',
    ]);
  });

  it('highlights a hub on every one of its tab addresses', () => {
    expect(ownsPath('/payments', '/payables/payment-requests/abc')).toBe(true);
    expect(ownsPath('/payables/bills', '/payables/inbox')).toBe(true);
    expect(ownsPath('/invoices/vat-register', '/payables/vat-register')).toBe(true);
    expect(ownsPath('/customers', '/customers/verification')).toBe(true);
    expect(ownsPath('/customers', '/customers/abc')).toBe(true);
    expect(ownsPath('/invoices', '/invoices/vat-register')).toBe(false);
  });
});
