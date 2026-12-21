// Integration coverage for S36 reorder rules, alerts, purchase request hand-off, and the hourly sweep.
// Real: migrated Postgres, tenant-scoped transactions, stock ledger, availability, audit, and domain events.
// Faked: the notification transport and PurchaseRequestsService boundary.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/reorder/reorder.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { CreatePurchaseRequestBody, RoleKey } from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  domainEvents,
  parties,
  purchaseRequestLines,
  purchaseRequests,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
  stockReorderAlerts,
  vendorAccounts,
  vendors,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Dec } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, type Actor, type TxScope, withTx } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { NoopSerialRegisterAdapter } from '../ports/noop-serial-register.adapter';
import { StockLedgerService } from '../stock/stock-ledger.service';
import type { StockDocumentRef, StockPlace } from '../stock/stock-ledger.types';
import { StockAvailabilityAdapter } from '../stock/read/stock-availability.adapter';
import { StockReadService } from '../stock/read/stock-read.service';
import { onOrderQuantities } from '../stock/read/on-order';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { ReorderAlertWriter } from './reorder-alerts';
import { ReorderService } from './reorder.service';
import { ReorderSweeper } from './reorder.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let userId = '';
let departmentId = '';
let costCenterId = '';
const ids = { unit: '', category: '', w1: '', w2: '', w1Location: '', w2Location: '' };
let vendorId = '';
let taxCodeId = '';
let nextPoSequence = 1;
const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: new Map(),
};
const userActor = (): Actor => ({ kind: 'user', id: userId, correlationId: 'reorder-test' });
const caller = {
  current: () => ({
    scope: current.scope,
    actor: userActor(),
    principal: {
      userId,
      zitadelUserId: 'reorder-test-user',
      ...current.scope,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: 'reorder-test-idp',
      roles: ['procurement', 'warehouse'] as RoleKey[],
      departmentId,
      status: 'active' as const,
      grants: current.grants,
    } satisfies Principal,
  }),
};

const notices: { role: RoleKey; dedupeKey: string }[] = [];
let nudges = 0;
const notify = {
  notifyRole: (_tx: DbTransaction, role: RoleKey, input: { dedupeKey: string }) => {
    notices.push({ role, dedupeKey: input.dedupeKey });
  },
  nudge: () => {
    nudges += 1;
  },
};

const fixtureId = async (query: SQL, scope = current.scope): Promise<string> =>
  withTx(db, scope, systemActor('reorder-test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });

async function item(code: string, tracking: 'none' | 'serial' = 'none'): Promise<string> {
  return fixtureId(
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${current.scope.tenantId}, ${code}, ${`Item ${code}`}, 'stock', ${tracking}, ${ids.unit}, ${ids.category})
        RETURNING id`,
  );
}

async function warehouse(code: string, scope = current.scope): Promise<string> {
  return fixtureId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${code}, ${`Warehouse ${code}`}, false)
        RETURNING id`,
    scope,
  );
}

async function location(
  warehouseId: string,
  code: string,
  scope = current.scope,
): Promise<StockPlace> {
  const locationId = await fixtureId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, ${code}, ${code}, 'storage')
        RETURNING id`,
    scope,
  );
  return { warehouseId, locationId, batchId: null };
}

const post = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, current.scope, userActor(), fn);
const doc = (sourceType: StockDocumentRef['sourceType']): StockDocumentRef => ({
  sourceType,
  sourceId: randomUUID(),
  occurredOn: '2026-12-15',
});
const ledger = new StockLedgerService(new NoopSerialRegisterAdapter());

async function receive(itemId: string, place: StockPlace, quantity: string): Promise<void> {
  await post((tx) =>
    ledger.postIn(tx, current.scope, userActor(), doc('receipt'), [
      {
        sourceLineId: randomUUID(),
        movementType: 'receipt',
        itemId,
        place,
        quantity,
        valueNpr: '100.00',
      },
    ]),
  );
}

async function draftRequestId(): Promise<string> {
  return withTx(db, current.scope, systemActor('reorder-test'), async (tx) => {
    const [request] = await tx
      .insert(purchaseRequests)
      .values({
        tenantId: current.scope.tenantId,
        organizationId: current.scope.organizationId,
        requestType: 'goods',
        departmentId,
        requesterUserId: userId,
        costCenterId,
        justification: 'On-order integration fixture',
        requiredBy: '2026-12-31',
        budgetCode: 'IT-2026',
      })
      .returning({ id: purchaseRequests.id });
    return request!.id;
  });
}

async function issuedPoLine(
  itemId: string,
  ordered: string,
  cancelled: string,
  status: 'issued' | 'partially_received' | 'draft' | 'cancelled',
): Promise<{ purchaseOrderId: string; lineId: string }> {
  const requestId = await draftRequestId();
  const sequence = nextPoSequence++;
  return withTx(db, current.scope, systemActor('reorder-test'), async (tx) => {
    const [po] = await tx
      .insert(purchaseOrders)
      .values({
        tenantId: current.scope.tenantId,
        organizationId: current.scope.organizationId,
        number: `PO-S36-${randomUUID()}`,
        numberSeq: sequence,
        fiscalYear: '2083/84',
        purchaseRequestId: requestId,
        vendorId,
        currency: 'NPR',
        status,
        paymentTermsDays: 0,
        approvedTotal: '100.00',
        fxRate: '1.000000',
        approvedTotalNpr: '100.00',
        approvedBand: 'base',
        currentVersion: status === 'draft' ? 0 : 1,
        issuedAt: status === 'draft' ? null : new Date(),
        issuedBy: status === 'draft' ? null : userId,
        closedReason: status === 'cancelled' ? 'Integration fixture' : null,
        createdBy: userId,
      })
      .returning({ id: purchaseOrders.id });
    const gross = new Dec(ordered).toFixed(2);
    const [line] = await tx
      .insert(purchaseOrderLines)
      .values({
        tenantId: current.scope.tenantId,
        organizationId: current.scope.organizationId,
        purchaseOrderId: po!.id,
        purchaseRequestId: requestId,
        lineNo: 1,
        kind: 'goods',
        description: 'Reorder line',
        uom: 'pcs',
        orderedQuantity: ordered,
        cancelledQuantity: cancelled,
        unitPrice: '1.00',
        taxCodeId,
        gross,
        taxAmount: '0.00',
        lineTotal: gross,
        itemId,
      })
      .returning({ id: purchaseOrderLines.id });
    return { purchaseOrderId: po!.id, lineId: line!.id };
  });
}

async function addReceipt(
  po: { purchaseOrderId: string; lineId: string },
  quantity: string,
  status: 'confirmed' | 'discarded' | 'reversed',
  reversal?: { receiptId: string; lineId: string },
): Promise<{ receiptId: string; lineId: string }> {
  const sequence = nextPoSequence++;
  return withTx(db, current.scope, systemActor('reorder-test'), async (tx) => {
    const [receipt] = await tx
      .insert(receipts)
      .values({
        tenantId: current.scope.tenantId,
        organizationId: current.scope.organizationId,
        number: `GRN-S36-${randomUUID()}`,
        numberSeq: sequence,
        fiscalYear: '2083/84',
        purchaseOrderId: po.purchaseOrderId,
        kind: 'goods',
        receivedAt: '2026-12-15',
        status,
        createdBy: userId,
        confirmedBy: status === 'discarded' ? null : userId,
        confirmedAt: status === 'discarded' ? null : new Date(),
        reversesReceiptId: reversal?.receiptId ?? null,
        reversalReason: reversal ? 'Reversing test receipt' : null,
      })
      .returning({ id: receipts.id });
    const [line] = await tx
      .insert(receiptLines)
      .values({
        tenantId: current.scope.tenantId,
        organizationId: current.scope.organizationId,
        receiptId: receipt!.id,
        purchaseOrderId: po.purchaseOrderId,
        poLineId: po.lineId,
        lineNo: 1,
        quantity,
        reversesReceiptLineId: reversal?.lineId ?? null,
      })
      .returning({ id: receiptLines.id });
    return { receiptId: receipt!.id, lineId: line!.id };
  });
}

function requestBody(): CreatePurchaseRequestBody {
  return {
    requestType: 'goods',
    departmentId,
    costCenterId,
    budgetCode: 'IT-2026',
    requiredBy: '2026-12-31',
    currency: 'NPR',
    justification: 'Reorder integration fixture',
    isEmergency: false,
    lines: [],
  };
}

let reorder: ReorderService;
let writer: ReorderAlertWriter;
let sweeper: ReorderSweeper;
let stockReads: StockReadService;
let createdRequests: { id: string; body: CreatePurchaseRequestBody; key: string }[];

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const organizationB = randomUUID();
  scopeB = { tenantId: scopeA.tenantId, organizationId: organizationB };
  await fixtureId(
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${organizationB}, ${scopeA.tenantId}, ${organizationB}, 'Entity B', ${`B-${organizationB}`}, 'Entity B', false)`,
    scopeB,
  );
  current.scope = scopeA;
  ({ userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId }));
  departmentId = (await createDepartment(appPool, scopeA)).departmentId;
  costCenterId = (await createCostCenter(appPool, scopeA)).costCenterId;

  ids.unit = await fixtureId(
    sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
  );
  ids.category = await fixtureId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  vendorId = (
    await createParty(appPool, {
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
      kind: 'vendor',
    })
  ).partyId;
  taxCodeId = await fixtureId(
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scopeA.tenantId}, 'S36-ZERO', 'S36 Zero', 'zero', 0, false, '2020-01-01') RETURNING id`,
  );
  await withTx(db, scopeA, systemActor('reorder-test'), async (tx) => {
    await tx
      .update(parties)
      .set({ legalName: 'S36 integration vendor', panVatNo: '123456789' })
      .where(eq(parties.id, vendorId));
    await tx.insert(vendors).values({
      id: vendorId,
      tenantId: scopeA.tenantId,
      createdBy: userId,
    });
    await tx.insert(vendorAccounts).values({
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
      vendorId,
      defaultCurrency: 'NPR',
    });
  });
  ids.w1 = await warehouse('W1');
  ids.w2 = await warehouse('W2');
  ids.w1Location = (await location(ids.w1, 'MAIN')).locationId;
  ids.w2Location = (await location(ids.w2, 'MAIN')).locationId;

  const audit = new AuditService(db);
  const availability = new StockAvailabilityAdapter(db);
  writer = new ReorderAlertWriter(
    availability,
    notify as unknown as NotifyService,
    audit,
    new EventsService(),
  );
  const requests = {
    create: async (body: CreatePurchaseRequestBody, key: string) => {
      const requestId = await withTx(db, current.scope, userActor(), async (tx) => {
        const [request] = await tx
          .insert(purchaseRequests)
          .values({
            tenantId: current.scope.tenantId,
            organizationId: current.scope.organizationId,
            requestType: body.requestType,
            departmentId: body.departmentId,
            requesterUserId: userId,
            costCenterId: body.costCenterId,
            justification: body.justification,
            requiredBy: body.requiredBy,
            budgetCode: body.budgetCode,
            currency: body.currency,
          })
          .returning({ id: purchaseRequests.id });
        for (const [index, line] of body.lines.entries()) {
          await tx.insert(purchaseRequestLines).values({
            tenantId: current.scope.tenantId,
            organizationId: current.scope.organizationId,
            purchaseRequestId: request!.id,
            lineNo: index + 1,
            description: line.description,
            requiresSerials: line.requiresSerials,
            uom: line.uom,
            quantity: line.quantity,
            estimatedUnitPrice: line.estimatedUnitPrice,
            estimatedAmount: new Dec(line.quantity).times(line.estimatedUnitPrice).toFixed(2),
            itemId: line.itemId ?? null,
          });
        }
        return request!.id;
      });
      createdRequests.push({ id: requestId, body, key });
      return { id: requestId };
    },
  };
  reorder = new ReorderService(
    db,
    caller,
    audit,
    writer,
    notify as unknown as NotifyService,
    requests as unknown as ConstructorParameters<typeof ReorderService>[5],
    availability,
  );
  sweeper = new ReorderSweeper(new TenantRunner(db), writer, notify as unknown as NotifyService);
  stockReads = new StockReadService(db, caller);
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = new Map([
    ['inventory.reorder.manage', 'all'],
    ['procurement.pr.create', 'all'],
    ['inventory.stock.read', 'all'],
  ]);
  notices.length = 0;
  nudges = 0;
  createdRequests = [];
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('reorder integration', () => {
  it('creates and lists a rule with available stock and entity on-order totals', async () => {
    const itemId = await item(`CAB-${randomUUID().slice(0, 6)}`);
    const place = {
      warehouseId: ids.w1,
      locationId: ids.w1Location,
      batchId: null,
    } satisfies StockPlace;
    await receive(itemId, place, '10');
    await post((tx) =>
      ledger.reserve(
        tx,
        current.scope,
        userActor(),
        { sourceType: 'delivery_order', sourceId: randomUUID() },
        [{ sourceLineId: randomUUID(), itemId, place, quantity: '3' }],
      ),
    );
    const saved = await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '2', reorderQuantity: '20', active: true },
      randomUUID(),
    );
    const listed = await reorder.listRules({ itemId, limit: 25, offset: 0 });
    expect(saved).toMatchObject({ version: 1, available: '7.0000', onOrder: '0.0000' });
    expect(listed).toMatchObject({
      total: 1,
      rows: [{ id: saved.id, available: '7.0000', onOrder: '0.0000' }],
    });
    expect((await stockReads.itemAvailability(itemId)).totals.onOrder).toBe('0.0000');
  });

  it('rejects duplicate, stale, service-item, and foreign-entity-warehouse writes', async () => {
    const itemId = await item(`DUP-${randomUUID().slice(0, 6)}`);
    const rule = {
      itemId,
      warehouseId: ids.w1,
      minQuantity: '0',
      reorderQuantity: '1',
      active: true,
    } as const;
    await reorder.putRule(rule, randomUUID());
    await expect(reorder.putRule(rule, randomUUID())).rejects.toBeInstanceOf(ConflictException);
    await expect(
      reorder.putRule({ ...rule, expectedVersion: 8 }, randomUUID()),
    ).rejects.toBeInstanceOf(ConflictException);
    const serviceItemId = await fixtureId(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id)
          VALUES (${current.scope.tenantId}, ${`SUP-${randomUUID().slice(0, 6)}`}, 'Service', 'service', 'none', ${ids.unit}) RETURNING id`,
    );
    await expect(
      reorder.putRule({ ...rule, itemId: serviceItemId }, randomUUID()),
    ).rejects.toMatchObject({
      status: 422,
    });
    const foreignWarehouse = await warehouse(`WB-${randomUUID().slice(0, 5)}`, scopeB);
    await expect(
      reorder.putRule({ ...rule, warehouseId: foreignWarehouse }, randomUUID()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('opens one alert at the minimum, publishes an event, and stays quiet above the minimum', async () => {
    const itemId = await item(`LOW-${randomUUID().slice(0, 6)}`);
    const low = await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '0', reorderQuantity: '5', active: true },
      randomUUID(),
    );
    const alerts = await reorder.listAlerts({ limit: 25, offset: 0 });
    const openedAlert = alerts.rows.find((row) => row.ruleId === low.id)!;
    const events = await withTx(db, scopeA, userActor(), async (tx) =>
      tx
        .select({ id: domainEvents.id })
        .from(domainEvents)
        .where(
          and(
            eq(domainEvents.type, 'stock.reorder_alert_opened'),
            eq(domainEvents.entityId, openedAlert.id),
          ),
        ),
    );
    expect(openedAlert?.availableAtOpen).toBe('0.0000');
    expect(events).toHaveLength(1);
    expect(notices.map(({ role }) => role)).toEqual(['procurement', 'warehouse']);
    expect(notices[0]?.dedupeKey).toMatch(/^reorder_alert:.+:opened$/);
    expect(notices[0]?.dedupeKey).toBe(notices[1]?.dedupeKey);
    expect(nudges).toBe(1);

    const highItem = await item(`HIGH-${randomUUID().slice(0, 6)}`);
    await receive(
      highItem,
      { warehouseId: ids.w1, locationId: ids.w1Location, batchId: null },
      '1',
    );
    await reorder.putRule(
      {
        itemId: highItem,
        warehouseId: ids.w1,
        minQuantity: '0',
        reorderQuantity: '5',
        active: true,
      },
      randomUUID(),
    );
    expect(
      (await reorder.listAlerts({ limit: 25, offset: 0 })).rows.map((row) => row.ruleId),
    ).toContain(low.id);
  });

  it('counts reservations, resolves after restocking, and resolves immediately when disabled', async () => {
    const itemId = await item(`RES-${randomUUID().slice(0, 6)}`);
    const place = {
      warehouseId: ids.w1,
      locationId: ids.w1Location,
      batchId: null,
    } satisfies StockPlace;
    await receive(itemId, place, '10');
    await post((tx) =>
      ledger.reserve(
        tx,
        current.scope,
        userActor(),
        { sourceType: 'delivery_order', sourceId: randomUUID() },
        [{ sourceLineId: randomUUID(), itemId, place, quantity: '3' }],
      ),
    );
    const saved = await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '8', reorderQuantity: '10', active: true },
      randomUUID(),
    );
    expect(saved.available).toBe('7.0000');
    const opened = (await reorder.listAlerts({ limit: 25, offset: 0 })).rows.find(
      (row) => row.itemId === itemId,
    )!;
    await receive(itemId, place, '5');
    const afterReceipt = await post(async (tx) =>
      writer.evaluate(tx, current.scope, await writer.loadStates(tx, current.scope, [saved.id])),
    );
    expect(afterReceipt.resolved).toBe(1);
    expect(
      (await reorder.listAlerts({ state: 'resolved', limit: 25, offset: 0 })).rows[0]
        ?.resolvedReason,
    ).toBe('restocked');
    expect(opened.id).toBeTruthy();

    const offItem = await item(`OFF-${randomUUID().slice(0, 6)}`);
    const offRule = await reorder.putRule(
      {
        itemId: offItem,
        warehouseId: ids.w1,
        minQuantity: '0',
        reorderQuantity: '3',
        active: true,
      },
      randomUUID(),
    );
    await reorder.putRule(
      {
        itemId: offItem,
        warehouseId: ids.w1,
        minQuantity: '0',
        reorderQuantity: '3',
        active: false,
        expectedVersion: offRule.version,
      },
      randomUUID(),
    );
    expect(
      (await reorder.listAlerts({ state: 'resolved', limit: 25, offset: 0 })).rows[0]
        ?.resolvedReason,
    ).toBe('rule_off');
  });

  it('raises and links one draft request with the catalogue item and serial requirement', async () => {
    const itemCode = `SER-${randomUUID().slice(0, 6)}`;
    const itemId = await item(itemCode, 'serial');
    await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '0', reorderQuantity: '20', active: true },
      randomUUID(),
    );
    const alert = (await reorder.listAlerts({ limit: 25, offset: 0 })).rows.find(
      (row) => row.itemCode === itemCode,
    )!;
    const body = {
      requestType: 'goods' as const,
      departmentId,
      costCenterId,
      budgetCode: 'IT-2026',
      requiredBy: '2026-12-31',
      currency: 'NPR' as const,
      estimatedUnitPrice: '100.00',
    };
    const key = randomUUID();
    const raised = await reorder.raisePurchaseRequest(alert.id, body, key);
    expect(await reorder.raisePurchaseRequest(alert.id, body, key)).toEqual(raised);
    expect(createdRequests).toHaveLength(1);
    expect(createdRequests[0]?.body.justification).toContain(itemCode);
    const lines = await withTx(db, scopeA, userActor(), async (tx) =>
      tx
        .select({
          itemId: purchaseRequestLines.itemId,
          quantity: purchaseRequestLines.quantity,
          requiresSerials: purchaseRequestLines.requiresSerials,
        })
        .from(purchaseRequestLines)
        .where(eq(purchaseRequestLines.purchaseRequestId, raised.purchaseRequestId)),
    );
    expect(lines).toEqual([{ itemId, quantity: '20.0000', requiresSerials: true }]);
    expect(
      (await reorder.listAlerts({ limit: 25, offset: 0 })).rows.find(
        (row) => row.itemCode === itemCode,
      )?.purchaseRequestId,
    ).toBe(raised.purchaseRequestId);
    await expect(reorder.raisePurchaseRequest(alert.id, body, randomUUID())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("requires purchase-request permission and hides another entity's rules and alerts", async () => {
    const itemId = await item(`ISO-${randomUUID().slice(0, 6)}`);
    await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '0', reorderQuantity: '2', active: true },
      randomUUID(),
    );
    const alert = (await reorder.listAlerts({ limit: 25, offset: 0 })).rows.find(
      (row) => row.itemId === itemId,
    )!;
    current.grants = new Map([['inventory.reorder.manage', 'all']]);
    await expect(
      reorder.raisePurchaseRequest(
        alert.id,
        { ...requestBody(), estimatedUnitPrice: '1.00' },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    current.grants = new Map([
      ['inventory.reorder.manage', 'all'],
      ['procurement.pr.create', 'all'],
    ]);
    current.scope = scopeB;
    expect((await reorder.listRules({ limit: 25, offset: 0 })).rows).toEqual([]);
    expect((await reorder.listAlerts({ limit: 25, offset: 0 })).rows).toEqual([]);
    await expect(
      reorder.raisePurchaseRequest(
        alert.id,
        { ...requestBody(), estimatedUnitPrice: '1.00' },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts issued quantities after cancellations and receipts, including reversals', async () => {
    const itemId = await item(`ORD-${randomUUID().slice(0, 6)}`);
    const issued = await issuedPoLine(itemId, '10', '2', 'issued');
    const confirmed = await addReceipt(issued, '3', 'confirmed');
    await addReceipt(issued, '5', 'discarded');
    await issuedPoLine(itemId, '5', '0', 'partially_received');
    await issuedPoLine(itemId, '7', '0', 'draft');
    await issuedPoLine(itemId, '4', '0', 'cancelled');

    expect(await onOrderQuantities(db, scopeA, [itemId])).toEqual(new Map([[itemId, '10.0000']]));
    await receive(itemId, { warehouseId: ids.w1, locationId: ids.w1Location, batchId: null }, '1');
    const availability = await stockReads.itemAvailability(itemId);
    expect(availability.totals.onOrder).toBe('10.0000');
    expect(availability.warehouses.map((row) => row.onOrder)).toEqual(['0.0000']);

    await addReceipt(issued, '-3', 'reversed', confirmed);
    expect(await onOrderQuantities(db, scopeA, [itemId])).toEqual(new Map([[itemId, '13.0000']]));
  });

  it('sweeps each entity and the second pass changes no alert state', async () => {
    const itemId = await item(`SWP-${randomUUID().slice(0, 6)}`);
    await reorder.putRule(
      { itemId, warehouseId: ids.w1, minQuantity: '0', reorderQuantity: '2', active: true },
      randomUUID(),
    );
    current.scope = scopeB;
    const warehouseB = await warehouse(`WB-${randomUUID().slice(0, 5)}`);
    await reorder.putRule(
      { itemId, warehouseId: warehouseB, minQuantity: '0', reorderQuantity: '2', active: true },
      randomUUID(),
    );
    current.scope = scopeA;
    const first = await sweeper.sweep();
    const alertCountBefore = await withTx(db, scopeA, userActor(), async (tx) =>
      tx
        .select({ id: stockReorderAlerts.id })
        .from(stockReorderAlerts)
        .where(
          and(
            eq(stockReorderAlerts.tenantId, scopeA.tenantId),
            sql`${stockReorderAlerts.resolvedAt} is null`,
          ),
        ),
    );
    const second = await sweeper.sweep();
    const alertCountAfter = await withTx(db, scopeA, userActor(), async (tx) =>
      tx
        .select({ id: stockReorderAlerts.id })
        .from(stockReorderAlerts)
        .where(
          and(
            eq(stockReorderAlerts.tenantId, scopeA.tenantId),
            sql`${stockReorderAlerts.resolvedAt} is null`,
          ),
        ),
    );
    expect(first.entities).toBe(2);
    expect(second).toMatchObject({ opened: 0, resolved: 0 });
    expect(alertCountAfter).toHaveLength(alertCountBefore.length);
  });
});
