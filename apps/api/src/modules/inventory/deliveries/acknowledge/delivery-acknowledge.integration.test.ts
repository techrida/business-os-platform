import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { DbTransaction, TxScope } from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { LedgerService } from '../../../ledger/ledger.service';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { SalesOrdersService } from '../../../sales-orders/sales-orders.service';
import { codeOf, createRecordingPostingPort } from '../../test/harness';
import { DeliveryDispatchService } from '../dispatch/delivery-dispatch.service';
import { createDeliveryHarness, type DeliveryHarness } from '../test/harness';
import { insertConfirmedSalesOrder } from '../testing/delivery-order-fixture';
import { DeliveryAcknowledgeService } from './delivery-acknowledge.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: DeliveryHarness;
let ownerPool: DeliveryHarness['ownerPool'];
let fixture: DeliveryHarness['f'];
let scope: TxScope;
let grants: DeliveryHarness['current']['grants'];
let itemId = '';
let warehouseId = '';
let locationId = '';
let orders: DeliveryHarness['orders'];
let dispatch: DeliveryDispatchService;
let acknowledge: DeliveryAcknowledgeService;

const run = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> => h.run(fn);
const addSignedNote = (
  ownerId: string,
  status: 'awaiting_content' | 'infected' | 'clean',
  createdBy: string | null,
) => h.insertSignedNote(ownerId, status, createdBy);
const addDeliverySchedule = (
  salesOrderId: string,
  lines: Parameters<DeliveryHarness['addDeliverySchedule']>[1],
) => h.addDeliverySchedule(salesOrderId, lines);
const addManualRelease = (salesOrderId: string) => h.addManualRelease(salesOrderId);
const createProjectForOrder = (salesOrderId: string) =>
  h.createProjectForOrder(salesOrderId, 'Delivery billing project');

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
    { dispatchedOn: h.today(), expectedVersion: reserved.version },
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

beforeAll(async () => {
  h = await createDeliveryHarness({
    categoryCode: 'ACK',
    categoryName: 'Acknowledgement test',
    warehouseCode: 'ACK-W',
    warehouseName: 'Acknowledgement',
    mainCode: 'ACK-MAIN',
    mainName: 'Main',
  });
  ({ ownerPool, f: fixture, scopeA: scope, orders, warehouseId, mainId: locationId } = h);
  grants = h.current.grants;
  itemId = await h.newItem({ code: 'ACK', name: 'Acknowledgement cable' });
  await h.receive({ itemId, quantity: '10', valueNpr: '1000.00' });

  dispatch = new DeliveryDispatchService(
    h.db,
    h.caller,
    h.ledger,
    new DeliveryGate(h.db, new LedgerService()),
    h.audit,
    new EventsService(),
    createRecordingPostingPort(),
  );
  const salesOrders = new SalesOrdersService(
    h.db,
    new SettingsService(h.db),
    new NumberingService(),
    h.audit,
    new LedgerService(),
    h.caller,
    () => new Date(),
  );
  acknowledge = new DeliveryAcknowledgeService(
    h.db,
    h.caller,
    salesOrders,
    h.audit,
    new EventsService(),
  );
});

afterAll(async () => {
  if (h) await h.close();
});

describe('delivery acknowledgement on a real database', () => {
  it('requires a clean staff signed note and marks the completed delivery line billable', async () => {
    const order = await h.seedConfirmedOrder([
      { quantity: '1', supplyKind: 'goods', catalogItemId: itemId },
    ]);
    await addDeliverySchedule(order.salesOrderId, [
      { seq: 1, trigger: 'delivery', percent: '100.0000', amount: '100.00', status: 'planned' },
    ]);
    const { created, dispatched } = await dispatchLines(order.salesOrderId, [
      { salesOrderLineId: order.lineIds[0]!, itemId, quantity: '1' },
    ]);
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
    const order = await h.seedConfirmedOrder([
      { quantity: '1', supplyKind: 'goods', catalogItemId: itemId },
    ]);
    const { created, dispatched } = await dispatchLines(order.salesOrderId, [
      { salesOrderLineId: order.lineIds[0]!, itemId, quantity: '1' },
    ]);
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
