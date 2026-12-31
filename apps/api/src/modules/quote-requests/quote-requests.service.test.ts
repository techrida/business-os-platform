// Unit tests of the portal and staff quote request services with fake stores: customer isolation, server
// price snapshots, staff review/dismiss/convert transitions, and the staff/customer door.
import type { RoleKey } from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { UserDirectory } from '../../platform/authz/user-directory';
import type { Db } from '../../platform/db/db.module';
import type { NotifyService } from '../../platform/notify/notify.service';
import type { NumberingService } from '../../platform/settings/numbering.service';
import type { SellableCatalogItem } from '../client-catalog/catalog-items';
import { PortalQuoteRequestsService } from './portal-quote-requests.service';
import type { QuoteRequestCaller } from './quote-requests.caller';
import type { QuoteRequestRowRecord, QuoteRequestWithLines } from './quote-requests.rules';
import type { QuoteRequestStore } from './quote-requests.store';
import { StaffQuoteRequestsService } from './staff-quote-requests.service';

const TENANT = '0a000000-0000-4000-8000-000000000001';
const ORG = '0a000000-0000-4000-8000-000000000002';
const CUSTOMER = '0a000000-0000-4000-8000-000000000003';
const OTHER_CUSTOMER = '0a000000-0000-4000-8000-000000000004';
const USER = '0a000000-0000-4000-8000-000000000009';
const OWNER = '0a000000-0000-4000-8000-000000000011';
const SALES = '0a000000-0000-4000-8000-000000000012';
const MANAGER = '0a000000-0000-4000-8000-000000000013';
const FOUNDER = '0a000000-0000-4000-8000-000000000014';
const ITEM_ID = '1b000000-0000-4000-8000-000000000001';
const HIDDEN_ITEM_ID = '1b000000-0000-4000-8000-000000000002';
const QUOTATION_ID = '4e000000-0000-4000-8000-000000000001';

const ITEM: SellableCatalogItem = {
  id: ITEM_ID,
  code: 'ITEM-1',
  name: 'Steel pipe',
  categoryName: 'Pipes',
  unitName: 'nos',
  unitPrice: '120.50',
  currencyCode: 'NPR',
  hsCode: '7306',
  defaultTaxCodeId: '2c000000-0000-4000-8000-000000000001',
  supplyKind: 'goods',
};
const HIDDEN_ITEM: SellableCatalogItem = {
  ...ITEM,
  id: HIDDEN_ITEM_ID,
  code: 'ITEM-2',
  name: 'Secret item',
  unitPrice: '999.00',
};

const principalOf = (over: Partial<Principal> = {}): Principal => ({
  userId: USER,
  zitadelUserId: 'zitadel-user',
  tenantId: TENANT,
  organizationId: ORG,
  orgKind: 'customer',
  partyId: CUSTOMER,
  idpOrgId: '0a000000-0000-4000-8000-00000000000a',
  roles: ['customer_user'],
  departmentId: null,
  status: 'active',
  grants: new Map([
    ['portal.quotation.read', 'customer_org'],
    ['portal.quotation.respond', 'customer_org'],
  ]),
  ...over,
});

const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
const db = { transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as unknown as Db;

function makeCaller(principal: Principal): QuoteRequestCaller {
  return {
    current: () => ({
      scope: { tenantId: TENANT, organizationId: ORG },
      actor: { kind: 'user' as const, id: USER, correlationId: 'test-corr' },
      principal,
    }),
  };
}

function makeStore() {
  const state = {
    requests: [] as QuoteRequestWithLines[],
    config: { useCustomItems: false, itemIds: [ITEM_ID] },
    quotationCustomers: new Map<string, string | null>([[QUOTATION_ID, CUSTOMER]]),
    ownerUserId: null as string | null,
    roleHolders: {} as Partial<Record<RoleKey, string[]>>,
    rolesGranting: [] as RoleKey[],
    seq: 0,
  };
  const nextId = (prefix: string) => {
    state.seq += 1;
    return `${prefix}0000000-0000-4000-8000-${String(state.seq).padStart(12, '0')}`;
  };
  const store: QuoteRequestStore = {
    listSellableCatalog: vi.fn<QuoteRequestStore['listSellableCatalog']>(() =>
      Promise.resolve([ITEM, HIDDEN_ITEM]),
    ),
    loadCatalogConfig: vi.fn<QuoteRequestStore['loadCatalogConfig']>(() =>
      Promise.resolve(state.config),
    ),
    insertRequest: vi.fn<QuoteRequestStore['insertRequest']>((_tx, scope, input) => {
      const row: QuoteRequestRowRecord = {
        id: nextId('1'),
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        customerId: input.customerId,
        requestNumber: input.requestNumber,
        status: 'requested',
        notes: input.notes,
        currencyCode: input.currencyCode,
        convertedQuotationId: null,
        requestedByUserId: input.requestedByUserId,
        createdAt: input.now,
        updatedAt: input.now,
      };
      state.requests.push({ ...row, customerName: 'Acme', lines: [] });
      return Promise.resolve(row);
    }),
    insertLines: vi.fn<QuoteRequestStore['insertLines']>((_tx, _scope, requestId, lines) => {
      const saved = lines.map((line) => ({
        id: nextId('2'),
        lineOrder: line.lineOrder,
        catalogItemId: line.catalogItemId,
        itemName: line.itemName,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        notes: line.notes,
      }));
      const owner = state.requests.find((request) => request.id === requestId);
      if (owner) owner.lines = saved;
      return Promise.resolve(saved);
    }),
    listPortalRequests: vi.fn<QuoteRequestStore['listPortalRequests']>((_tx, _scope, customerId) =>
      Promise.resolve(
        state.requests.filter(
          (request) => request.customerId === customerId && request.status !== 'dismissed',
        ),
      ),
    ),
    listRequests: vi.fn<QuoteRequestStore['listRequests']>(() =>
      Promise.resolve(
        state.requests.map((request) => ({ ...request, lineCount: request.lines.length })),
      ),
    ),
    getRequest: vi.fn<QuoteRequestStore['getRequest']>((_tx, _scope, id) => {
      const request = state.requests.find((row) => row.id === id);
      return Promise.resolve(request === undefined ? undefined : { ...request });
    }),
    lockRequest: vi.fn<QuoteRequestStore['lockRequest']>((_tx, _scope, id) => {
      const request = state.requests.find((row) => row.id === id);
      return Promise.resolve(request === undefined ? undefined : { ...request });
    }),
    updateStatus: vi.fn<QuoteRequestStore['updateStatus']>(
      (_tx, _scope, id, status, convertedQuotationId, now) => {
        const request = state.requests.find((row) => row.id === id);
        if (request !== undefined) {
          request.status = status;
          request.convertedQuotationId = convertedQuotationId;
          request.updatedAt = now;
        }
        return Promise.resolve();
      },
    ),
    quotationCustomer: vi.fn<QuoteRequestStore['quotationCustomer']>((_tx, _scope, id) =>
      Promise.resolve(state.quotationCustomers.get(id)),
    ),
    updateRequest: vi.fn<QuoteRequestStore['updateRequest']>((_tx, _scope, id, input) => {
      const request = state.requests.find((row) => row.id === id);
      if (request === undefined) throw new Error('missing request');
      request.notes = input.notes;
      request.updatedAt = input.now;
      return Promise.resolve({ ...request });
    }),
    deleteLines: vi.fn<QuoteRequestStore['deleteLines']>((_tx, _scope, id) => {
      const request = state.requests.find((row) => row.id === id);
      if (request !== undefined) request.lines = [];
      return Promise.resolve();
    }),
    customerOwnerUserId: vi.fn<QuoteRequestStore['customerOwnerUserId']>(() =>
      Promise.resolve(state.ownerUserId),
    ),
    rolesGranting: vi.fn<QuoteRequestStore['rolesGranting']>(() =>
      Promise.resolve(state.rolesGranting),
    ),
  };
  return { store, state };
}

function portalSetup(principal: Principal = principalOf()) {
  const { store, state } = makeStore();
  const numbering = {
    issue: vi.fn<NumberingService['issue']>(() =>
      Promise.resolve({ number: 'RQ-2082/83-00001', seq: 1, fiscalYear: '2082/83' }),
    ),
  };
  const audit = { record: vi.fn<AuditService['record']>(() => Promise.resolve()) };
  const users = {
    userIdsWithRole: vi.fn((_scope: unknown, role: RoleKey) =>
      Promise.resolve(state.roleHolders[role] ?? []),
    ),
    userIdsWithRoles: vi.fn((_scope: unknown, roles: readonly RoleKey[]) =>
      Promise.resolve(new Map(roles.map((role) => [role, state.roleHolders[role] ?? []]))),
    ),
    emailOf: vi.fn(() => Promise.resolve(null)),
  } as unknown as UserDirectory;
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve()),
    nudge: vi.fn(() => Promise.resolve()),
  } as unknown as NotifyService;
  const service = new PortalQuoteRequestsService(
    db,
    store,
    makeCaller(principal),
    numbering as unknown as NumberingService,
    audit as unknown as AuditService,
    users,
    notify,
  );
  return { service, store, state, numbering, audit, users, notify };
}

const REQUEST_ID = '10000000-0000-4000-8000-000000000001';

function requestRecord(over: Partial<QuoteRequestWithLines> = {}): QuoteRequestWithLines {
  return {
    id: REQUEST_ID,
    tenantId: TENANT,
    organizationId: ORG,
    customerId: CUSTOMER,
    requestNumber: 'RQ-2082/83-00001',
    status: 'requested',
    notes: null,
    currencyCode: 'NPR',
    convertedQuotationId: null,
    requestedByUserId: USER,
    createdAt: new Date('2026-12-29T10:00:00.000Z'),
    updatedAt: new Date('2026-12-29T10:00:00.000Z'),
    customerName: 'Acme',
    lines: [],
    ...over,
  };
}

function staffSetup(principal: Principal = principalOf({ orgKind: 'staff', partyId: null })) {
  const { store, state } = makeStore();
  const audit = { record: vi.fn<AuditService['record']>(() => Promise.resolve()) };
  const service = new StaffQuoteRequestsService(
    db,
    store,
    makeCaller(principal),
    audit as unknown as AuditService,
  );
  return { service, store, state, audit };
}

describe('PortalQuoteRequestsService', () => {
  it('refuses a staff caller before reading anything', () => {
    const { service, store } = portalSetup(principalOf({ orgKind: 'staff', partyId: null }));
    expect(() => service.catalog()).toThrow(ForbiddenException);
    expect(() => service.list()).toThrow(ForbiddenException);
    expect(() => service.create({ lines: [{ itemName: 'X', quantity: '1' }] })).toThrow(
      ForbiddenException,
    );
    expect(store.listSellableCatalog).not.toHaveBeenCalled();
  });

  it('the catalog returns only visible items, without HS code or standard cost', async () => {
    const { service } = portalSetup();
    expect(await service.catalog()).toEqual([
      {
        id: ITEM_ID,
        code: 'ITEM-1',
        name: 'Steel pipe',
        unitName: 'nos',
        unitPrice: '120.50',
        currencyCode: 'NPR',
      },
    ]);
  });

  it('a custom list replaces the organisation default for the catalog', async () => {
    const { service, store, state } = portalSetup();
    state.config = { useCustomItems: true, itemIds: [HIDDEN_ITEM_ID] };
    const catalog = await service.catalog();
    expect(catalog.map((item) => item.id)).toEqual([HIDDEN_ITEM_ID]);
    expect(store.loadCatalogConfig).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      CUSTOMER,
    );
  });

  it('submits a request with server price snapshots, custom lines unpriced, and a generated number', async () => {
    const { service, state, numbering, audit } = portalSetup();
    const created = await service.create({
      notes: '  Please quote  ',
      lines: [
        { catalogItemId: ITEM_ID, itemName: 'Ignored name', quantity: '2' },
        { itemName: '  Installation  ', quantity: '1.5', notes: 'on site' },
      ],
    });
    expect(numbering.issue).toHaveBeenCalledWith(expect.anything(), 'RQ', expect.any(Date));
    expect(created).toMatchObject({
      requestNumber: 'RQ-2082/83-00001',
      status: 'requested',
      notes: 'Please quote',
      currencyCode: 'NPR',
      lines: [
        { catalogItemId: ITEM_ID, itemName: 'Steel pipe', quantity: '2', unitPrice: '120.50' },
        { catalogItemId: null, itemName: 'Installation', quantity: '1.5', unitPrice: null },
      ],
    });
    expect(state.requests).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
      action: 'quote_request.created',
      entityType: 'quote_requests',
      entityId: created.id,
      after: {
        requestNumber: 'RQ-2082/83-00001',
        customerId: CUSTOMER,
        lineCount: 2,
        currencyCode: 'NPR',
      },
    });
  });

  it('refuses an item the customer cannot see, a zero quantity and a blank item name', async () => {
    const { service, state } = portalSetup();
    await expect(
      service.create({
        lines: [{ catalogItemId: HIDDEN_ITEM_ID, itemName: 'Secret item', quantity: '1' }],
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.create({ lines: [{ itemName: 'Thing', quantity: '0' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ lines: [{ itemName: '   ', quantity: '1' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(state.requests).toHaveLength(0);
  });

  it('lists the customer requests with converted shown as quoted, and never dismissed ones', async () => {
    const { service, state } = portalSetup();
    const base = {
      tenantId: TENANT,
      organizationId: ORG,
      customerId: CUSTOMER,
      notes: null,
      currencyCode: 'NPR',
      convertedQuotationId: null,
      requestedByUserId: USER,
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
      updatedAt: new Date('2026-12-29T10:00:00.000Z'),
      customerName: 'Acme',
      lines: [],
    };
    state.requests.push(
      {
        ...base,
        id: '10000000-0000-4000-8000-000000000001',
        requestNumber: 'RQ-1',
        status: 'requested',
      },
      {
        ...base,
        id: '10000000-0000-4000-8000-000000000002',
        requestNumber: 'RQ-2',
        status: 'converted',
        convertedQuotationId: QUOTATION_ID,
      },
      {
        ...base,
        id: '10000000-0000-4000-8000-000000000003',
        requestNumber: 'RQ-3',
        status: 'dismissed',
      },
    );
    const listed = await service.list();
    expect(listed.map((request) => [request.requestNumber, request.status])).toEqual([
      ['RQ-1', 'requested'],
      ['RQ-2', 'quoted'],
    ]);
  });

  it('reads one of the caller own requests and refuses another customer or unknown id', async () => {
    const { service, state } = portalSetup();
    state.requests.push(requestRecord());
    expect(await service.get(REQUEST_ID)).toMatchObject({
      id: REQUEST_ID,
      requestNumber: 'RQ-2082/83-00001',
      status: 'requested',
    });
    state.requests.push(
      requestRecord({ id: '10000000-0000-4000-8000-000000000002', customerId: OTHER_CUSTOMER }),
    );
    await expect(service.get('10000000-0000-4000-8000-000000000002')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.get('10000000-0000-4000-8000-000000000099')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('edits an open request with server price snapshots, replacing its lines and notes', async () => {
    const { service, state, audit } = portalSetup();
    state.requests.push(
      requestRecord({
        lines: [
          {
            id: '20000000-0000-4000-8000-000000000001',
            lineOrder: 1,
            catalogItemId: ITEM_ID,
            itemName: 'Steel pipe',
            quantity: '2',
            unitPrice: '120.50',
            notes: null,
          },
        ],
      }),
    );
    const updated = await service.update(REQUEST_ID, {
      notes: '  Updated request  ',
      lines: [
        { catalogItemId: ITEM_ID, itemName: 'Whatever', quantity: '3' },
        { itemName: 'Labour', quantity: '1.5' },
      ],
    });
    expect(updated).toMatchObject({
      id: REQUEST_ID,
      status: 'requested',
      notes: 'Updated request',
      lines: [
        { catalogItemId: ITEM_ID, itemName: 'Steel pipe', quantity: '3', unitPrice: '120.50' },
        { catalogItemId: null, itemName: 'Labour', quantity: '1.5', unitPrice: null },
      ],
    });
    expect(state.requests[0]!.lines).toHaveLength(2);
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
      action: 'quote_request.updated',
      entityType: 'quote_requests',
      entityId: REQUEST_ID,
      before: { status: 'requested', notes: null },
      after: { status: 'requested', notes: 'Updated request', lineCount: 2 },
    });
  });

  it('refuses to edit a converted, dismissed or another customer request', async () => {
    const { service, state } = portalSetup();
    state.requests.push(
      requestRecord({
        id: '10000000-0000-4000-8000-000000000001',
        status: 'converted',
        convertedQuotationId: QUOTATION_ID,
      }),
      requestRecord({ id: '10000000-0000-4000-8000-000000000002', status: 'dismissed' }),
      requestRecord({
        id: '10000000-0000-4000-8000-000000000003',
        customerId: OTHER_CUSTOMER,
      }),
    );
    const body = { lines: [{ itemName: 'Thing', quantity: '1' }] };
    await expect(service.update('10000000-0000-4000-8000-000000000001', body)).rejects.toThrow(
      'Only open quote requests can be edited.',
    );
    await expect(service.update('10000000-0000-4000-8000-000000000002', body)).rejects.toThrow(
      'Only open quote requests can be edited.',
    );
    await expect(
      service.update('10000000-0000-4000-8000-000000000003', body),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('notifies the customer owner and active sales staff, not the founder', async () => {
    const { service, state, notify } = portalSetup();
    state.ownerUserId = OWNER;
    state.roleHolders = { sales: [SALES], founder: [FOUNDER], management: [MANAGER] };
    const created = await service.create({ lines: [{ itemName: 'Thing', quantity: '1' }] });
    const notifyUser = vi.mocked(notify.notifyUser);
    expect(notifyUser.mock.calls.map((call) => call[1].userId)).toEqual([OWNER, SALES]);
    for (const call of notifyUser.mock.calls) {
      expect(call[1]).toMatchObject({
        link: `/quotations/new?quoteRequestId=${created.id}`,
        dedupeKey: `quote_request.created:${created.id}`,
      });
    }
    expect(notifyUser).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: FOUNDER }),
    );
    expect(notify.nudge).toHaveBeenCalledOnce();
  });

  it('falls back to staff whose role grants quotation.draft when there is no owner or sales', async () => {
    const { service, state, notify } = portalSetup();
    state.ownerUserId = null;
    state.roleHolders = { management: [MANAGER], founder: [FOUNDER] };
    state.rolesGranting = ['sales', 'management', 'founder'];
    await service.create({ lines: [{ itemName: 'Thing', quantity: '1' }] });
    const recipients = vi.mocked(notify.notifyUser).mock.calls.map((call) => call[1].userId);
    expect(recipients).toEqual([MANAGER]);
    expect(notify.nudge).toHaveBeenCalledOnce();
  });

  it('falls back to the founder when no owner, sales or other quotation.draft staff exist', async () => {
    const { service, state, notify } = portalSetup();
    state.ownerUserId = null;
    state.roleHolders = { founder: [FOUNDER] };
    state.rolesGranting = ['sales', 'founder'];
    await service.create({ lines: [{ itemName: 'Thing', quantity: '1' }] });
    const recipients = vi.mocked(notify.notifyUser).mock.calls.map((call) => call[1].userId);
    expect(recipients).toEqual([FOUNDER]);
    expect(notify.nudge).toHaveBeenCalledOnce();
  });

  it('notifies staff when an open request is updated', async () => {
    const { service, state, notify } = portalSetup();
    state.requests.push(requestRecord());
    state.ownerUserId = OWNER;
    state.roleHolders = { sales: [SALES], founder: [FOUNDER] };
    await service.update(REQUEST_ID, {
      notes: 'Changed',
      lines: [{ itemName: 'Thing', quantity: '2' }],
    });
    const notifyUser = vi.mocked(notify.notifyUser);
    expect(notifyUser.mock.calls.map((call) => call[1].userId)).toEqual([OWNER, SALES]);
    for (const call of notifyUser.mock.calls) {
      expect(call[1]).toMatchObject({
        link: `/quotations/new?quoteRequestId=${REQUEST_ID}`,
      });
      expect(call[1].dedupeKey).toContain(`quote_request.updated:${REQUEST_ID}:`);
    }
    expect(notify.nudge).toHaveBeenCalledOnce();
  });
});

describe('StaffQuoteRequestsService', () => {
  it('refuses a customer caller', () => {
    const { service, store } = staffSetup(principalOf());
    expect(() => service.list()).toThrow(ForbiddenException);
    expect(store.listRequests).not.toHaveBeenCalled();
  });

  it('lists and reads a request with its lines; an unknown id is 404', async () => {
    const { service, state } = staffSetup();
    state.requests.push({
      id: '10000000-0000-4000-8000-000000000001',
      tenantId: TENANT,
      organizationId: ORG,
      customerId: CUSTOMER,
      requestNumber: 'RQ-2082/83-00001',
      status: 'requested',
      notes: null,
      currencyCode: 'NPR',
      convertedQuotationId: null,
      requestedByUserId: USER,
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
      updatedAt: new Date('2026-12-29T10:00:00.000Z'),
      customerName: 'Acme',
      lines: [
        {
          id: '20000000-0000-4000-8000-000000000001',
          lineOrder: 1,
          catalogItemId: ITEM_ID,
          itemName: 'Steel pipe',
          quantity: '2',
          unitPrice: '120.50',
          notes: null,
        },
      ],
    });
    const list = await service.list();
    expect(list).toMatchObject([
      { id: '10000000-0000-4000-8000-000000000001', customerName: 'Acme', lineCount: 1 },
    ]);
    const detail = await service.get('10000000-0000-4000-8000-000000000001');
    expect(detail.lines).toHaveLength(1);
    await expect(service.get('10000000-0000-4000-8000-000000000099')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('dismisses an open request and refuses one that is no longer open', async () => {
    const { service, state, audit } = staffSetup();
    state.requests.push({
      id: '10000000-0000-4000-8000-000000000001',
      tenantId: TENANT,
      organizationId: ORG,
      customerId: CUSTOMER,
      requestNumber: 'RQ-2082/83-00001',
      status: 'requested',
      notes: null,
      currencyCode: 'NPR',
      convertedQuotationId: null,
      requestedByUserId: USER,
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
      updatedAt: new Date('2026-12-29T10:00:00.000Z'),
      customerName: 'Acme',
      lines: [],
    });
    const dismissed = await service.dismiss('10000000-0000-4000-8000-000000000001');
    expect(dismissed.status).toBe('dismissed');
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
      action: 'quote_request.dismissed',
      entityType: 'quote_requests',
      entityId: '10000000-0000-4000-8000-000000000001',
      before: { status: 'requested' },
      after: { status: 'dismissed' },
    });
    await expect(service.dismiss('10000000-0000-4000-8000-000000000001')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('marks a request converted only for a quotation of the same customer', async () => {
    const { service, state, audit } = staffSetup();
    state.requests.push({
      id: '10000000-0000-4000-8000-000000000001',
      tenantId: TENANT,
      organizationId: ORG,
      customerId: CUSTOMER,
      requestNumber: 'RQ-2082/83-00001',
      status: 'requested',
      notes: null,
      currencyCode: 'NPR',
      convertedQuotationId: null,
      requestedByUserId: USER,
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
      updatedAt: new Date('2026-12-29T10:00:00.000Z'),
      customerName: 'Acme',
      lines: [],
    });
    state.quotationCustomers.set('4e000000-0000-4000-8000-000000000002', OTHER_CUSTOMER);
    await expect(
      service.markConverted('10000000-0000-4000-8000-000000000001', {
        quotationId: '4e000000-0000-4000-8000-000000000002',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.markConverted('10000000-0000-4000-8000-000000000001', {
        quotationId: '4e000000-0000-4000-8000-000000000099',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const converted = await service.markConverted('10000000-0000-4000-8000-000000000001', {
      quotationId: QUOTATION_ID,
    });
    expect(converted).toMatchObject({
      status: 'converted',
      convertedQuotationId: QUOTATION_ID,
    });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
      action: 'quote_request.converted',
      entityType: 'quote_requests',
      entityId: '10000000-0000-4000-8000-000000000001',
      before: { status: 'requested' },
      after: { status: 'converted', quotationId: QUOTATION_ID },
    });
    await expect(
      service.markConverted('10000000-0000-4000-8000-000000000001', {
        quotationId: QUOTATION_ID,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
