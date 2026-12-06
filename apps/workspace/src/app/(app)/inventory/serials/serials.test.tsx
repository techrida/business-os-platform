import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/inventory/serials',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['store'] } as Session;
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn(() => Promise.resolve(session)) }));
const held = vi.hoisted(() => ({ grants: new Set<string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(held.grants),
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((p: string) => held.grants.has(p)),
}));
vi.mock('@/lib/registry/assemble', async (original) => ({
  ...(await original<typeof import('@/lib/registry/assemble')>()),
  visibleTabs: () => [
    { id: 'supply.stock.stock', label: 'Stock', href: '/inventory/stock' },
    { id: 'supply.stock.serials', label: 'Serials and batches', href: '/inventory/serials' },
  ],
}));
const api = vi.hoisted(() => ({
  listStockSerials: vi.fn(),
  listStockBatches: vi.fn(),
  getStockSerial: vi.fn(),
}));
vi.mock('@/lib/api-serials', () => api);
vi.mock('@/lib/api-catalogue', () => ({ getCatalogItem: vi.fn() }));

const { default: SerialsPage } = await import('./page');
const { default: SerialPage } = await import('./[id]/page');

const ID = '11111111-1111-4111-8111-111111111111';
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s  ]+/g, ' ');
const renderList = async (params: Record<string, string> = {}) =>
  visible(
    renderToStaticMarkup(
      (await SerialsPage({ searchParams: Promise.resolve(params) })) as ReactElement,
    ),
  );
const renderUnit = async () =>
  visible(
    renderToStaticMarkup(
      (await SerialPage({ params: Promise.resolve({ id: ID }) })) as ReactElement,
    ),
  );

const unit = {
  id: ID,
  itemId: '22222222-2222-4222-8222-222222222222',
  itemCode: 'LAP',
  itemName: 'Laptop',
  serialNo: 'SN-1',
  status: 'delivered',
  warehouseCode: null,
  locationId: null,
  locationCode: null,
  batchNo: null,
  customerName: 'Rich Moneyworth',
  salesOrderNumber: 'SO-1',
  projectName: null,
  vendorWarrantyUntil: '2027-12-31',
  customerWarrantyUntil: null,
};

const view = {
  ...unit,
  receiptId: '33333333-3333-4333-8333-333333333333',
  receiptNumber: 'RCV-1',
  vendorId: null,
  vendorName: null,
  customerPartyId: '44444444-4444-4444-8444-444444444444',
  salesOrderId: '55555555-5555-4555-8555-555555555555',
  projectId: null,
  deliveryOrderId: null,
  deliveryOrderNumber: null,
  events: [
    {
      id: 'e1',
      fromStatus: null,
      toStatus: 'in_stock',
      documentType: 'receipt',
      documentId: '33333333-3333-4333-8333-333333333333',
      documentNumber: 'RCV-1',
      changedAt: '2026-12-01T04:00:00.000Z',
      changedByName: 'Stocky Shelver',
    },
    {
      id: 'e2',
      fromStatus: 'reserved',
      toStatus: 'delivered',
      documentType: 'delivery_order',
      documentId: '66666666-6666-4666-8666-666666666666',
      documentNumber: null,
      changedAt: '2026-12-02T04:00:00.000Z',
      changedByName: 'Stocky Shelver',
    },
  ],
};

describe('lists serials and batches, and the unit page shows its history', () => {
  beforeEach(() => {
    held.grants = new Set(['inventory.stock.read']);
    api.listStockSerials.mockReset().mockResolvedValue({ items: [unit], total: 1 });
    api.listStockBatches.mockReset().mockResolvedValue({ items: [], total: 0 });
    api.getStockSerial.mockReset().mockResolvedValue(view);
  });

  it('lists serials and batches, and the unit page shows its history', async () => {
    const list = await renderList();
    expect(list).toContain('Serials and batches');
    expect(list).toContain(' Serials ');
    expect(list).toContain(' Batches ');
    expect(list).toContain('SN-1');
    expect(list).toContain('Delivered');
    expect(list).not.toContain(' Cost ');

    api.listStockSerials.mockResolvedValue({ items: [], total: 0 });
    expect(await renderList()).toContain('No serial numbers yet');
    expect(await renderList({ view: 'batches' })).toContain('No batches yet');

    const page = await renderUnit();
    expect(page).toContain('Serial SN-1');
    expect(page).toContain('Customer');
    expect(page).toContain('Order');
    expect(page).toContain('Receipt RCV-1');
    expect(page).toContain('In stock');
    expect(page).toContain('Delivery order');
    expect(page).toContain('Reserved to Delivered');

    api.getStockSerial.mockResolvedValue({ ...view, events: [] });
    expect(await renderUnit()).toContain('Nothing recorded yet.');

    held.grants = new Set();
    expect(await renderList()).toContain('Your roles do not include stock.');
    expect(await renderUnit()).toContain('Your roles do not include stock.');
  });
});
