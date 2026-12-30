// Unit tests of ClientCatalogService and its split rules: empty tables hide everything from clients, a client
// uses the organisation default unless use_custom_items is on, and a save replaces one scope's list atomically.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Db } from '../../platform/db/db.module';
import type { Principal } from '../../platform/authz/principal';
import type { SellableCatalogItem } from './catalog-items';
import type { ClientCatalogCaller } from './client-catalog.service';
import { ClientCatalogService } from './client-catalog.service';
import type { ClientCatalogStore } from './client-catalog.store';

const TENANT = '0a000000-0000-4000-8000-000000000001';
const ORG = '0a000000-0000-4000-8000-000000000002';
const USER = '0a000000-0000-4000-8000-000000000009';
const CUSTOMER = '0a000000-0000-4000-8000-000000000003';

const item = (n: number, over: Partial<SellableCatalogItem> = {}): SellableCatalogItem => ({
  id: `1b000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  code: `ITEM-${n}`,
  name: `Item ${n}`,
  categoryName: 'Category',
  unitName: 'nos',
  unitPrice: '100.00',
  currencyCode: 'NPR',
  hsCode: '7306',
  defaultTaxCodeId: null,
  supplyKind: 'goods',
  ...over,
});

const ITEMS = [item(1), item(2), item(3)];

const principalOf = (over: Partial<Principal> = {}): Principal => ({
  userId: USER,
  zitadelUserId: 'zitadel-user',
  tenantId: TENANT,
  organizationId: ORG,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: '0a000000-0000-4000-8000-00000000000a',
  roles: ['founder'],
  departmentId: null,
  status: 'active',
  grants: new Map([
    ['catalogue.read', 'all'],
    ['catalogue.write', 'all'],
  ]),
  ...over,
});

const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
const db = { transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as unknown as Db;

const caller: ClientCatalogCaller = {
  current: () => ({
    scope: { tenantId: TENANT, organizationId: ORG },
    actor: { kind: 'user' as const, id: USER, correlationId: 'test-corr' },
    principal: principalOf(),
  }),
};

function setup() {
  let orgIds: string[] = [];
  const customerIds = new Map<string, string[]>();
  const settings = new Map<string, boolean>();
  const store: ClientCatalogStore = {
    listItems: vi.fn<ClientCatalogStore['listItems']>(() => Promise.resolve(ITEMS)),
    loadConfig: vi.fn<ClientCatalogStore['loadConfig']>((_tx, _scope, customerId) => {
      if (customerId === null) return Promise.resolve({ useCustomItems: false, itemIds: orgIds });
      const useCustomItems = settings.get(customerId) ?? false;
      return Promise.resolve({
        useCustomItems,
        itemIds: useCustomItems ? (customerIds.get(customerId) ?? []) : orgIds,
      });
    }),
    customerExists: vi.fn<ClientCatalogStore['customerExists']>((_tx, _scope, id) =>
      Promise.resolve(id === CUSTOMER),
    ),
    saveOrgDefault: vi.fn<ClientCatalogStore['saveOrgDefault']>((_tx, _scope, _actor, ids) => {
      orgIds = [...ids];
      return Promise.resolve();
    }),
    saveCustomerOverride: vi.fn<ClientCatalogStore['saveCustomerOverride']>(
      (_tx, _scope, _actor, id, useCustomItems, ids) => {
        settings.set(id, useCustomItems);
        customerIds.set(id, [...ids]);
        return Promise.resolve();
      },
    ),
  };
  const audit = { record: vi.fn<AuditService['record']>(() => Promise.resolve()) };
  const service = new ClientCatalogService(db, store, caller, audit as unknown as AuditService);
  return { service, store, audit };
}

describe('ClientCatalogService', () => {
  it('starts hidden: the organisation default is empty, so every item is available', async () => {
    const { service } = setup();
    const result = await service.get({});
    expect(result.mode).toBe('org_default');
    expect(result.useCustomItems).toBe(false);
    expect(result.visible).toEqual([]);
    expect(result.available.map((i) => i.code)).toEqual(['ITEM-1', 'ITEM-2', 'ITEM-3']);
  });

  it('splits the chosen organisation default items, and exposes only the staff fields', async () => {
    const { service, store } = setup();
    await service.update({ itemIds: [ITEMS[0]!.id, ITEMS[2]!.id, ITEMS[2]!.id] });
    expect(store.saveOrgDefault).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      USER,
      [ITEMS[0]!.id, ITEMS[2]!.id],
      expect.any(Date),
    );
    const result = await service.get({});
    expect(result.visible.map((i) => i.code)).toEqual(['ITEM-1', 'ITEM-3']);
    expect(result.available.map((i) => i.code)).toEqual(['ITEM-2']);
    expect(Object.keys(result.visible[0]!)).toEqual([
      'id',
      'code',
      'name',
      'categoryName',
      'unitName',
      'unitPrice',
    ]);
  });

  it('a client uses the organisation default until its custom list is switched on', async () => {
    const { service, store } = setup();
    await service.update({ itemIds: [ITEMS[0]!.id] });
    const inherited = await service.get({ customerId: CUSTOMER });
    expect(inherited).toMatchObject({ mode: 'org_default', useCustomItems: false });
    expect(inherited.visible.map((i) => i.code)).toEqual(['ITEM-1']);

    const custom = await service.update({
      customerId: CUSTOMER,
      useCustomItems: true,
      itemIds: [ITEMS[1]!.id],
    });
    expect(store.saveCustomerOverride).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      USER,
      CUSTOMER,
      true,
      [ITEMS[1]!.id],
      expect.any(Date),
    );
    expect(custom).toMatchObject({ mode: 'custom', useCustomItems: true });
    expect(custom.visible.map((i) => i.code)).toEqual(['ITEM-2']);
    expect(custom.available.map((i) => i.code)).toEqual(['ITEM-1', 'ITEM-3']);

    const read = await service.get({ customerId: CUSTOMER });
    expect(read).toMatchObject({ mode: 'custom', useCustomItems: true });
    expect(read.visible.map((i) => i.code)).toEqual(['ITEM-2']);
  });

  it('records an audit event for the organisation default and for a client override', async () => {
    const { service, audit } = setup();
    await service.update({ itemIds: [ITEMS[0]!.id] });
    await service.update({ customerId: CUSTOMER, useCustomItems: true, itemIds: [] });
    expect(audit.record).toHaveBeenNthCalledWith(1, expect.anything(), {
      action: 'client_catalog.updated',
      entityType: 'client_catalog',
      entityId: TENANT,
      after: { customerId: null, useCustomItems: false, itemIds: [ITEMS[0]!.id] },
    });
    expect(audit.record).toHaveBeenNthCalledWith(2, expect.anything(), {
      action: 'client_catalog.updated',
      entityType: 'client_catalog',
      entityId: CUSTOMER,
      after: { customerId: CUSTOMER, useCustomItems: true, itemIds: [] },
    });
  });

  it('refuses an item that is not active and sellable, and a customer that does not exist', async () => {
    const { service, store } = setup();
    await expect(
      service.update({ itemIds: ['2c000000-0000-4000-8000-000000000099'] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(store.saveOrgDefault).not.toHaveBeenCalled();
    await expect(
      service.update({
        customerId: '2c000000-0000-4000-8000-000000000099',
        useCustomItems: true,
        itemIds: [],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
