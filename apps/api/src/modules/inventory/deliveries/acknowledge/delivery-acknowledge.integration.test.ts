import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { documentVersions, documents } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import { type Actor, type DbTransaction, type TxScope, withTx } from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { LedgerService } from '../../../ledger/ledger.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../../quotations/drafting/quotation.fixture';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { SalesOrdersService } from '../../../sales-orders/sales-orders.service';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { DeliveryOrdersService } from '../delivery-orders.service';
import { insertConfirmedSalesOrder } from '../testing/delivery-order-fixture';
import type { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryAcknowledgeService } from './delivery-acknowledge.service';
import { DeliveryDispatchService } from '../dispatch/delivery-dispatch.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let itemId = '';
let unitId = '';
let categoryId = '';
let warehouseId = '';
let locationId = '';

const grants = new Map<Permission, Scope>([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.delivery.dispatch', 'all'],
  ['inventory.delivery.acknowledge', 'all'],
  ['inventory.cost.read', 'all'],
]);
const activeScope: { value: TxScope } = { value: { tenantId: '', organizationId: '' } };
const caller = {
  current: () => ({
    scope: activeScope.value,
    actor: { kind: 'user' as const, id: fixture.ownerUserId, correlationId: `ack-${randomUUID()}` },
    principal: {
      userId: fixture.ownerUserId,
      zitadelUserId: 'z-ack-test',
      ...activeScope.value,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active' as const,
      grants,
    } satisfies Principal,
  }),
} as unknown as DeliveryOrdersCaller;
const userActor = (): Actor => ({
  kind: 'user',
  id: fixture.ownerUserId,
  correlationId: `ack-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, scope, userActor(), fn);
const today = () => kathmanduDay(new Date());
const audit = () => new AuditService(db);
const ledger = new StockLedgerService(new SerialRegisterService());
const posting = {
  post: vi.fn(
    (_tx: DbTransaction, _scope: TxScope, _actor: Actor, event: { accountingDate: string }) =>
      Promise.resolve({
        created: true,
        accountingDate: event.accountingDate,
      }),
  ),
};

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return run(async (tx) => (await tx.execute<{ id: string }>(query)).rows[0]?.id ?? '');
}

async function prepareOrder(quantity: string, scheduleLine = false) {
  const order = await run((tx) =>
    insertConfirmedSalesOrder(
      tx,
      scope,
      {
        customerPartyId: fixture.customerPartyId,
        opportunityId: fixture.opportunityId,
        taxCodeId: fixture.taxCodeVat13Id,
      },
      [{ quantity, supplyKind: 'goods', catalogItemId: itemId }],
    ),
  );
  if (scheduleLine) {
    const amount = (Number(quantity) * 100).toFixed(2);
    await run((tx) =>
      tx.execute(sql`INSERT INTO app.billing_schedule_lines
      (tenant_id, organization_id, sales_order_id, seq, label, trigger, percent, amount, amount_npr, status)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${order.salesOrderId}, 1, 'On delivery', 'delivery',
        '100.0000', ${amount}, ${amount}, 'planned')`),
    );
  }
  const created = await orders.create(
    {
      salesOrderId: order.salesOrderId,
      warehouseId,
      lines: [{ salesOrderLineId: order.lineIds[0]!, itemId, quantity }],
    },
    randomUUID(),
  );
  const reserved = await orders.reserve(
    created.id,
    {
      lines: [{ lineId: created.lines[0]!.id, locationId }],
      expectedVersion: created.version,
    },
    randomUUID(),
  );
  const dispatched = await dispatch.dispatch(
    created.id,
    {
      dispatchedOn: today(),
      expectedVersion: reserved.version,
    },
    randomUUID(),
  );
  return { order, created, dispatched };
}

async function addSignedNote(
  ownerId: string,
  status: 'awaiting_content' | 'infected' | 'clean',
  createdBy: string | null,
) {
  const id = randomUUID();
  await run(async (tx) => {
    await tx.insert(documents).values({
      id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerType: 'delivery_order',
      ownerId,
      createdBy,
    });
    await tx.insert(documentVersions).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      documentId: id,
      version: 1,
      filename: 'signed.pdf',
      declaredMime: 'application/pdf',
      detectedMime: 'application/pdf',
      sizeBytes: 256,
      storageKey: `${scope.tenantId}/${id}`,
      status,
      uploadedBy: createdBy,
    });
  });
  return id;
}

async function addDeliverySchedule(
  salesOrderId: string,
  lines: {
    seq: number;
    trigger: 'advance' | 'delivery';
    percent: string;
    amount: string;
    status: string;
  }[],
) {
  await run(async (tx) => {
    for (const line of lines) {
      await tx.execute(sql`INSERT INTO app.billing_schedule_lines
        (tenant_id, organization_id, sales_order_id, seq, label, trigger, percent, amount, amount_npr, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${salesOrderId}, ${line.seq},
          ${line.trigger === 'advance' ? 'Advance' : 'On delivery'}, ${line.trigger}, ${line.percent},
          ${line.amount}, ${line.amount}, ${line.status})`);
    }
  });
}

async function addManualRelease(salesOrderId: string) {
  await run((tx) =>
    tx.execute(sql`INSERT INTO app.sales_order_delivery_releases
      (tenant_id, organization_id, sales_order_id, released_by_user_id, reason, order_amount_npr, threshold_npr)
      SELECT tenant_id, organization_id, id, ${fixture.ownerUserId}, 'Test release', amount_npr, 1000000
        FROM app.sales_orders WHERE id = ${salesOrderId}`),
  );
}

async function createProjectForOrder(salesOrderId: string): Promise<string> {
  return insertId(sql`INSERT INTO app.projects
    (tenant_id, organization_id, code, name, origin, type, customer_party_id, sales_order_id,
     project_manager_user_id, manual_reason)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${`P-${randomUUID().slice(0, 8)}`},
      'Delivery billing project', 'manual', 'hardware', ${fixture.customerPartyId}, ${salesOrderId},
      ${fixture.ownerUserId}, 'Delivery billing integration project') RETURNING id`);
}

async function dispatchLines(
  salesOrderId: string,
  lines: { salesOrderLineId: string; itemId: string; quantity: string }[],
) {
  const created = await orders.create({ salesOrderId, warehouseId, lines }, randomUUID());
  const reserved = await orders.reserve(
    created.id,
    {
      lines: created.lines.map((line) => ({ lineId: line.id, locationId })),
      expectedVersion: created.version,
    },
    randomUUID(),
  );
  const dispatched = await dispatch.dispatch(
    created.id,
    { dispatchedOn: today(), expectedVersion: reserved.version },
    randomUUID(),
  );
  return { created, dispatched };
}

async function acknowledgeWithCleanNote(deliveryOrderId: string, expectedVersion: number) {
  const ackDocumentId = await addSignedNote(deliveryOrderId, 'clean', fixture.ownerUserId);
  return acknowledge.acknowledge(
    deliveryOrderId,
    { expectedVersion, receivedByName: 'QA Receiver', ackDocumentId },
    randomUUID(),
  );
}

async function codeOf(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const response = error.getResponse() as { code?: string; message?: string };
      return {
        status: error.getStatus(),
        code: response.code ?? '',
        message: response.message ?? '',
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

let orders: DeliveryOrdersService;
let dispatch: DeliveryDispatchService;
let acknowledge: DeliveryAcknowledgeService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };
  activeScope.value = scope;
  unitId = await insertId(
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scope.tenantId} AND code = 'pcs'`,
  );
  categoryId = await insertId(sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
    VALUES (${scope.tenantId}, 'ACK', 'Acknowledgement test') RETURNING id`);
  warehouseId =
    await insertId(sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
    VALUES (${scope.tenantId}, ${scope.organizationId}, 'ACK-W', 'Acknowledgement', true) RETURNING id`);
  locationId =
    await insertId(sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'ACK-MAIN', 'Main', 'storage') RETURNING id`);
  itemId =
    await insertId(sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
    VALUES (${scope.tenantId}, ${`ACK-${randomUUID().slice(0, 8)}`}, 'Acknowledgement cable', 'stock', 'none', ${unitId}, ${categoryId}) RETURNING id`);
  await run((tx) =>
    ledger.postIn(
      tx,
      scope,
      userActor(),
      {
        sourceType: 'receipt',
        sourceId: randomUUID(),
        occurredOn: today(),
      },
      [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place: { warehouseId, locationId, batchId: null },
          quantity: '10',
          valueNpr: '1000.00',
        },
      ],
    ),
  );

  const sharedAudit = audit();
  orders = new DeliveryOrdersService(db, caller, ledger, new NumberingService(), sharedAudit);
  dispatch = new DeliveryDispatchService(
    db,
    caller,
    ledger,
    new DeliveryGate(db, new LedgerService()),
    sharedAudit,
    new EventsService(),
    posting,
  );
  const salesOrders = new SalesOrdersService(
    db,
    new SettingsService(db),
    new NumberingService(),
    sharedAudit,
    new LedgerService(),
    caller,
    () => new Date(),
  );
  acknowledge = new DeliveryAcknowledgeService(
    db,
    caller,
    salesOrders,
    sharedAudit,
    new EventsService(),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('delivery acknowledgement on a real database', () => {
  it('requires a clean staff signed note and marks the completed delivery line billable', async () => {
    const { created, dispatched } = await prepareOrder('1', true);
    const body = (ackDocumentId: string) => ({
      expectedVersion: dispatched.version,
      receivedByName: 'QA Receiver',
      ackDocumentId,
    });

    expect(
      await codeOf(acknowledge.acknowledge(created.id, body(randomUUID()), randomUUID())),
    ).toMatchObject({
      status: 422,
      code: 'evidence_required',
      message: 'Upload the signed delivery note.',
    });
    const rendered = await addSignedNote(created.id, 'clean', null);
    expect(
      await codeOf(acknowledge.acknowledge(created.id, body(rendered), randomUUID())),
    ).toMatchObject({
      status: 422,
      code: 'evidence_required',
      message: 'Upload the signed delivery note.',
    });
    const scanning = await addSignedNote(created.id, 'awaiting_content', fixture.ownerUserId);
    expect(
      await codeOf(acknowledge.acknowledge(created.id, body(scanning), randomUUID())),
    ).toMatchObject({
      status: 422,
      code: 'evidence_required',
      message: 'Wait until the signed delivery note has been checked, then record the delivery.',
    });
    const infected = await addSignedNote(created.id, 'infected', fixture.ownerUserId);
    expect(
      await codeOf(acknowledge.acknowledge(created.id, body(infected), randomUUID())),
    ).toMatchObject({
      status: 409,
      code: 'document_infected',
    });

    const clean = await addSignedNote(created.id, 'clean', fixture.ownerUserId);
    const result = await acknowledge.acknowledge(created.id, body(clean), randomUUID());
    expect(result).toMatchObject({
      status: 'delivered',
      receivedByName: 'QA Receiver',
      ackDocumentId: clean,
    });
    expect(result.acknowledgedAt).toBeTruthy();
    const acknowledgedRow = await ownerPool.query<{
      acknowledged_by: string;
      acknowledged_at: Date | null;
    }>('SELECT acknowledged_by, acknowledged_at FROM app.delivery_orders WHERE id = $1', [
      created.id,
    ]);
    expect(acknowledgedRow.rows[0]).toMatchObject({ acknowledged_by: fixture.ownerUserId });
    expect(acknowledgedRow.rows[0]?.acknowledged_at).toBeInstanceOf(Date);
    const billed = await ownerPool.query<{
      status: string;
      billable_evidence_document_id: string | null;
    }>(
      "SELECT status, billable_evidence_document_id FROM app.billing_schedule_lines WHERE sales_order_id = $1 AND trigger = 'delivery'",
      [
        (
          await ownerPool.query<{ sales_order_id: string }>(
            'SELECT sales_order_id FROM app.delivery_orders WHERE id = $1',
            [created.id],
          )
        ).rows[0]!.sales_order_id,
      ],
    );
    expect(billed.rows[0]).toMatchObject({
      status: 'billable',
      billable_evidence_document_id: clean,
    });
    expect(
      await codeOf(
        acknowledge.acknowledge(
          created.id,
          { ...body(clean), expectedVersion: result.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });

    const domain = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.domain_events WHERE type = 'delivery_order.delivered' AND entity_id = $1",
      [created.id],
    );
    expect(domain.rows[0]?.count).toBe('1');
    const auditRows = await ownerPool.query<{ action: string }>(
      "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action = 'inventory.delivery.acknowledged'",
      [created.id],
    );
    expect(auditRows.rows).toHaveLength(1);
  });

  it('does not acknowledge a reserved delivery order', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(
        tx,
        scope,
        {
          customerPartyId: fixture.customerPartyId,
          opportunityId: fixture.opportunityId,
          taxCodeId: fixture.taxCodeVat13Id,
        },
        [{ quantity: '1', supplyKind: 'goods', catalogItemId: itemId }],
      ),
    );
    const created = await orders.create(
      {
        salesOrderId: order.salesOrderId,
        warehouseId,
        lines: [{ salesOrderLineId: order.lineIds[0]!, itemId, quantity: '1' }],
      },
      randomUUID(),
    );
    const reserved = await orders.reserve(
      created.id,
      { lines: [{ lineId: created.lines[0]!.id, locationId }], expectedVersion: created.version },
      randomUUID(),
    );
    expect(
      await codeOf(
        acknowledge.acknowledge(
          created.id,
          {
            expectedVersion: reserved.version,
            receivedByName: 'QA Receiver',
            ackDocumentId: randomUUID(),
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it('marks delivery billing after all goods are acknowledged and skips project and absent lines', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(
        tx,
        scope,
        {
          customerPartyId: fixture.customerPartyId,
          opportunityId: fixture.opportunityId,
          taxCodeId: fixture.taxCodeVat13Id,
        },
        [
          { quantity: '4', supplyKind: 'goods', catalogItemId: itemId },
          { quantity: '1', supplyKind: 'service' },
        ],
      ),
    );
    await addDeliverySchedule(order.salesOrderId, [
      { seq: 1, trigger: 'advance', percent: '50.0000', amount: '250.00', status: 'billable' },
      { seq: 2, trigger: 'delivery', percent: '50.0000', amount: '250.00', status: 'planned' },
    ]);
    await addManualRelease(order.salesOrderId);

    const first = await dispatchLines(order.salesOrderId, [
      { salesOrderLineId: order.lineIds[0]!, itemId, quantity: '2' },
    ]);
    const firstAck = await acknowledgeWithCleanNote(first.created.id, first.dispatched.version);
    expect(firstAck.status).toBe('delivered');
    const firstSchedule = await ownerPool.query<{ status: string }>(
      "SELECT status FROM app.billing_schedule_lines WHERE sales_order_id = $1 AND trigger = 'delivery'",
      [order.salesOrderId],
    );
    expect(firstSchedule.rows[0]?.status).toBe('planned');

    const second = await dispatchLines(order.salesOrderId, [
      { salesOrderLineId: order.lineIds[0]!, itemId, quantity: '2' },
    ]);
    const secondAckDocumentId = await addSignedNote(
      second.created.id,
      'clean',
      fixture.ownerUserId,
    );
    const secondAck = await acknowledge.acknowledge(
      second.created.id,
      {
        expectedVersion: second.dispatched.version,
        receivedByName: 'QA Receiver',
        ackDocumentId: secondAckDocumentId,
      },
      randomUUID(),
    );
    expect(secondAck.status).toBe('delivered');
    const billable = await ownerPool.query<{
      status: string;
      billable_evidence_document_id: string | null;
    }>(
      "SELECT status, billable_evidence_document_id FROM app.billing_schedule_lines WHERE sales_order_id = $1 AND trigger = 'delivery'",
      [order.salesOrderId],
    );
    expect(billable.rows[0]).toMatchObject({
      status: 'billable',
      billable_evidence_document_id: secondAckDocumentId,
    });
    const billableAudit = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM audit.audit_events WHERE action = 'sales_order.line_billable_from_delivery' AND entity_id = $1",
      [order.salesOrderId],
    );
    expect(billableAudit.rows[0]?.count).toBe('1');

    const projectOrder = await run((tx) =>
      insertConfirmedSalesOrder(
        tx,
        scope,
        {
          customerPartyId: fixture.customerPartyId,
          opportunityId: fixture.opportunityId,
          taxCodeId: fixture.taxCodeVat13Id,
        },
        [{ quantity: '1', supplyKind: 'goods', catalogItemId: itemId }],
      ),
    );
    await addDeliverySchedule(projectOrder.salesOrderId, [
      { seq: 1, trigger: 'delivery', percent: '100.0000', amount: '100.00', status: 'planned' },
    ]);
    const projectId = await createProjectForOrder(projectOrder.salesOrderId);
    await run((tx) =>
      tx.execute(sql`INSERT INTO app.project_milestones
        (tenant_id, organization_id, project_id, seq, title, sales_order_id,
         sales_order_schedule_line_seq, billing_status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${projectId}, 1, 'Delivery milestone',
          ${projectOrder.salesOrderId}, 1, 'pending')`),
    );
    const projectDelivery = await dispatchLines(projectOrder.salesOrderId, [
      { salesOrderLineId: projectOrder.lineIds[0]!, itemId, quantity: '1' },
    ]);
    const projectAck = await acknowledgeWithCleanNote(
      projectDelivery.created.id,
      projectDelivery.dispatched.version,
    );
    expect(projectAck.status).toBe('delivered');
    const projectSchedule = await ownerPool.query<{ status: string }>(
      "SELECT status FROM app.billing_schedule_lines WHERE sales_order_id = $1 AND trigger = 'delivery'",
      [projectOrder.salesOrderId],
    );
    expect(projectSchedule.rows[0]?.status).toBe('planned');

    const noScheduleOrder = await run((tx) =>
      insertConfirmedSalesOrder(
        tx,
        scope,
        {
          customerPartyId: fixture.customerPartyId,
          opportunityId: fixture.opportunityId,
          taxCodeId: fixture.taxCodeVat13Id,
        },
        [{ quantity: '1', supplyKind: 'goods', catalogItemId: itemId }],
      ),
    );
    const noScheduleDelivery = await dispatchLines(noScheduleOrder.salesOrderId, [
      { salesOrderLineId: noScheduleOrder.lineIds[0]!, itemId, quantity: '1' },
    ]);
    const noScheduleAck = await acknowledgeWithCleanNote(
      noScheduleDelivery.created.id,
      noScheduleDelivery.dispatched.version,
    );
    expect(noScheduleAck.status).toBe('delivered');
    const absentSchedule = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.billing_schedule_lines WHERE sales_order_id = $1 AND trigger = 'delivery'",
      [noScheduleOrder.salesOrderId],
    );
    expect(absentSchedule.rows[0]?.count).toBe('0');
  });

  it('returns can.openReturn === true when caller has inventory.return.manage', async () => {
    const { created, dispatched } = await prepareOrder('1', false);
    grants.set('inventory.return.manage', 'all');
    try {
      const ack = await acknowledgeWithCleanNote(created.id, dispatched.version);
      expect(ack.status).toBe('delivered');
      expect(ack.can.openReturn).toBe(true);
    } finally {
      grants.delete('inventory.return.manage');
    }
  });
});
