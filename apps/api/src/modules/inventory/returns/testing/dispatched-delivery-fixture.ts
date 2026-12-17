// Real-database fixture for the customer return service integration tests (P7 unit S34), composed over S32's
// stock adjustments fixture. One test database is shared by the file; each call seeds a fresh tenant.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type ApprovalActionBody,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createDb, createParty, createStaffUser, type DbHandle } from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import type { StockAdjustmentsService } from '../../adjustments/stock-adjustments.service';
import {
  createStockAdjustmentsFixture,
  type SharedStockAdjustmentsDb,
} from '../../adjustments/test/stock-adjustments.fixture';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from '../../deliveries/testing/delivery-order-fixture';
import { StockAvailabilityAdapter } from '../../stock/read/stock-availability.adapter';
import type { RecordingPostingPort } from '../../test/harness';
import { CustomerReturnsService } from '../customer-returns.service';
import type { StockReturnsCaller } from '../stock-returns.caller';
import { StockReturnsReadService } from '../stock-returns-read.service';

export type FixturePerson = 'sales' | 'warehouse' | 'accountant' | 'finance' | 'management';

const ROLE_OF: Record<FixturePerson | 'founder', RoleKey> = {
  sales: 'sales',
  warehouse: 'warehouse',
  accountant: 'accountant',
  finance: 'finance',
  management: 'management',
  founder: 'founder',
};

const EXTRA_GRANTS: Record<FixturePerson | 'founder', [Permission, Scope][]> = {
  sales: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['inventory.return.manage', 'all'],
  ],
  warehouse: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['inventory.stock.move', 'all'],
    ['inventory.adjustment.request', 'all'],
  ],
  accountant: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['inventory.adjustment.request', 'all'],
    ['documents.read', 'all'],
    ['documents.upload', 'all'],
    ['approvals.requests.read', 'all'],
  ],
  finance: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['documents.read', 'all'],
    ['approvals.requests.act', 'all'],
    ['approvals.requests.read', 'all'],
  ],
  management: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['documents.read', 'all'],
    ['approvals.requests.act', 'all'],
    ['approvals.requests.read', 'all'],
  ],
  founder: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['inventory.adjustment.request', 'all'],
    ['documents.read', 'all'],
    ['documents.upload', 'all'],
    ['approvals.requests.read', 'all'],
  ],
};

const grantsOf = (person: FixturePerson | 'founder'): Map<Permission, Scope> => {
  const role = ROLE_OF[person];
  return new Map<Permission, Scope>([
    ...(Object.entries(DEFAULT_ROLE_PERMISSIONS[role] ?? {}) as [Permission, Scope][]),
    ...EXTRA_GRANTS[person],
  ]);
};

export interface DispatchedDeliveryInput {
  cabQuantity: string;
  phnSerials: string[];
}

export interface DispatchedDelivery {
  deliveryOrderId: string;
  cabLineId: string;
  phnLineId: string;
}

export interface ReturnsFixture {
  ownerPool: DbHandle['pool'];
  scopeA: TxScope;
  scopeB: TxScope;
  users: Record<FixturePerson | 'founder', string>;
  service: CustomerReturnsService;
  read: StockReturnsReadService;
  adjustments: StockAdjustmentsService;
  posting: RecordingPostingPort;
  availability: StockAvailabilityAdapter;
  warehouseId: string;
  shelfId: string;
  quarantineId: string;
  categoryId: string;
  customerPartyId: string;
  customerName: string;
  otherCustomerPartyId: string;
  orderSeed: { customerPartyId: string; opportunityId: string; taxCodeId: string };
  items: { cab: string; phn: string };
  as(person: FixturePerson | 'founder'): void;
  useScope(scope: TxScope): void;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  today(): string;
  dispatchedDelivery(input: DispatchedDeliveryInput): Promise<DispatchedDelivery>;
  cleanFile(ownerId: string): Promise<string>;
  act(
    adjustmentId: string,
    action: ApprovalActionBody['action'],
    comment?: string,
  ): Promise<unknown>;
  seedCreditNote(input: {
    customerPartyId: string;
    status?: 'draft' | 'discarded';
  }): Promise<string>;
}

let shared: SharedStockAdjustmentsDb | null = null;

async function sharedDb(): Promise<SharedStockAdjustmentsDb> {
  if (shared) return shared;
  const testDb = await createTestDatabase();
  // appNoRlsUrl: the service tests call services outside a request context, when RLS has no tenant set.
  const appHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
  const ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
  shared = {
    testDb,
    appPool: appHandle.pool,
    ownerPool: ownerHandle.pool,
    db: appHandle.db as unknown as Db,
  };
  return shared;
}

export async function closeDispatchedDeliveryFixture(): Promise<void> {
  if (!shared) return;
  const current = shared;
  shared = null;
  await current.appPool.end();
  await current.ownerPool.end();
  await current.testDb.drop();
}

export async function createDispatchedDeliveryFixture(): Promise<ReturnsFixture> {
  const existingDb = await sharedDb();
  const base = await createStockAdjustmentsFixture({
    existingDb,
    grantsForRole: (role) => {
      const person = (Object.keys(ROLE_OF) as (FixturePerson | 'founder')[]).find(
        (key) => ROLE_OF[key] === role,
      );
      return grantsOf(person ?? 'accountant');
    },
  });
  const { scopeA, scopeB, warehouseId, main } = base;
  const run: ReturnsFixture['run'] = (work, scope) => base.run(work, scope);
  const tenantRef = { ...scopeA, idpOrgId: base.idpOrgId };
  const users: Record<FixturePerson | 'founder', string> = {
    ...base.users,
    sales: (await createStaffUser(base.ownerPool, { ...tenantRef, roleKeys: ['sales'] })).userId,
    warehouse: (await createStaffUser(base.ownerPool, { ...tenantRef, roleKeys: ['warehouse'] }))
      .userId,
  };

  const as = (person: FixturePerson | 'founder') => {
    base.setCaller(users[person], ROLE_OF[person], grantsOf(person));
  };
  as('sales');

  const caller: StockReturnsCaller = base.caller;
  const now = new Date();
  const today = () => kathmanduDateString(now);
  const read = new StockReturnsReadService(base.db, caller);
  const service = new CustomerReturnsService(
    base.db,
    caller,
    read,
    base.ledger,
    base.service,
    base.numbering,
    base.audit,
    base.posting,
    () => now,
  );
  base.service.registerDecidedHandler('return', (tx, scope, adjustment) =>
    service.onScrapDecided(tx, scope, adjustment),
  );
  const availability = new StockAvailabilityAdapter(base.db);

  // Customers and opportunity for confirmed sales orders.
  const customerName = 'Acme Returns Pvt. Ltd.';
  const { partyId: customerPartyId } = await createParty(base.appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  const { partyId: otherCustomerPartyId } = await createParty(base.appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  const opportunityId = await run(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country,
                                 address_line, address_city)
      VALUES (${customerPartyId}, ${scopeA.tenantId}, ${`CUS-${customerPartyId.slice(0, 8)}`},
              ${customerName}, 'acme returns', 'NP', '1 Durbar Marg', 'Kathmandu'),
             (${otherCustomerPartyId}, ${scopeA.tenantId}, ${`CUS-${otherCustomerPartyId.slice(0, 8)}`},
              'Other Buyer Pvt. Ltd.', 'other buyer', 'NP', '2 New Road', 'Kathmandu')
    `);
    const opp = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`DEAL-${randomUUID().slice(0, 8)}`},
              'Acme website', ${customerPartyId}, ${users.sales}, 'qualified')
      RETURNING id
    `);
    return opp.rows[0]!.id;
  });
  const orderSeed = { customerPartyId, opportunityId, taxCodeId: base.taxCodeId };

  const locationId = (code: string, kind: 'storage' | 'quarantine') =>
    run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId},
                ${`${code}-${randomUUID().slice(0, 8)}`}, ${code}, ${kind})
        RETURNING id
      `);
      return result.rows[0]!.id;
    });
  const shelfId = await locationId('SHELF', 'storage');
  const quarantineId = await locationId('QUARANTINE', 'quarantine');

  const warehouseActor = (): Actor => ({
    kind: 'user',
    id: users.warehouse,
    correlationId: 'returns-fixture-stock',
  });

  let deliveryNumber = 0;
  const dispatchedDelivery = async (
    input: DispatchedDeliveryInput,
  ): Promise<DispatchedDelivery> => {
    deliveryNumber += 1;
    const n = deliveryNumber;
    return withTx(base.db, scopeA, warehouseActor(), async (tx) => {
      const phnCount = input.phnSerials.length;
      const order = await insertConfirmedSalesOrder(tx, scopeA, orderSeed, [
        { quantity: input.cabQuantity, supplyKind: 'goods', catalogItemId: base.items.cab },
        { quantity: String(phnCount || 1), supplyKind: 'goods', catalogItemId: base.items.phn },
      ]);
      const first = await insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: base.items.cab,
        warehouseId,
        createdBy: users.warehouse,
        quantity: input.cabQuantity,
      });
      const line2 = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.delivery_order_lines
          (tenant_id, organization_id, delivery_order_id, sales_order_id, line_no, sales_order_line_id,
           item_id, quantity)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${first.deliveryOrderId},
                ${order.salesOrderId}, 2, ${order.lineIds[1]}, ${base.items.phn}, ${String(phnCount || 1)})
        RETURNING id
      `);
      const phnLineId = line2.rows[0]!.id;

      const serialRows =
        phnCount === 0
          ? []
          : (
              await tx.execute<{ id: string; serial_no: string }>(sql`
                SELECT id, serial_no FROM app.stock_serials
                WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
                  AND item_id = ${base.items.phn} AND status = 'in_stock'
              `)
            ).rows;
      const serialIds = input.phnSerials.map((no) => {
        const row = serialRows.find((r) => r.serial_no === no);
        if (!row) throw new Error(`fixture: serial ${no} is not in stock`);
        return row.id;
      });

      await base.ledger.reserve(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'delivery_order', sourceId: first.deliveryOrderId },
        [
          {
            sourceLineId: first.deliveryOrderLineId,
            itemId: base.items.cab,
            place: main,
            quantity: input.cabQuantity,
          },
          ...(phnCount > 0
            ? [
                {
                  sourceLineId: phnLineId,
                  itemId: base.items.phn,
                  place: main,
                  quantity: String(phnCount),
                  serialIds,
                },
              ]
            : []),
        ],
      );
      const out = await base.ledger.postOut(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'delivery_order', sourceId: first.deliveryOrderId, occurredOn: today() },
        [
          {
            sourceLineId: first.deliveryOrderLineId,
            movementType: 'delivery',
            itemId: base.items.cab,
            place: main,
            quantity: input.cabQuantity,
            fromReservation: true,
          },
          ...(phnCount > 0
            ? [
                {
                  sourceLineId: phnLineId,
                  movementType: 'delivery' as const,
                  itemId: base.items.phn,
                  place: main,
                  quantity: String(phnCount),
                  serialIds,
                  fromReservation: true,
                  delivery: {
                    customerPartyId,
                    salesOrderId: order.salesOrderId,
                    projectId: null,
                    deliveryOrderLineId: phnLineId,
                    customerWarrantyUntil: null,
                  },
                },
              ]
            : []),
        ],
      );
      for (const movement of out) {
        const lineId =
          movement.sourceLineId === first.deliveryOrderLineId
            ? first.deliveryOrderLineId
            : phnLineId;
        await tx.execute(sql`
          UPDATE app.delivery_order_lines
             SET location_id = ${main.locationId}, cost_npr = ${new Dec(movement.valueNpr).abs().toFixed(2)},
                 updated_at = now()
           WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
             AND id = ${lineId}
        `);
      }
      for (const serialId of serialIds) {
        await tx.execute(sql`
          INSERT INTO app.delivery_order_serials (tenant_id, organization_id, delivery_order_line_id, serial_id)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${phnLineId}, ${serialId})
        `);
      }
      await tx.execute(sql`
        UPDATE app.delivery_orders
           SET status = 'dispatched', number = ${`DO-T-${n}`}, number_seq = ${n},
               fiscal_year = '2083/84', dispatched_on = ${today()}, dispatched_at = now(),
               dispatched_by = ${users.warehouse}, updated_at = now()
         WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
           AND id = ${first.deliveryOrderId}
      `);
      return {
        deliveryOrderId: first.deliveryOrderId,
        cabLineId: first.deliveryOrderLineId,
        phnLineId,
      };
    });
  };

  const seedCreditNote = async (input: {
    customerPartyId: string;
    status?: 'draft' | 'discarded';
  }): Promise<string> =>
    run(async (tx) => {
      const seqRow = await tx.execute<{ seq: number }>(sql`
        SELECT COALESCE(max(seq), 0) + 1 AS seq FROM app.invoices
        WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
          AND fiscal_year = '2083/84'
      `);
      const seq = seqRow.rows[0]?.seq ?? 1;
      const original = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.invoices
          (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
           discount_amount, taxable_vat_amount, exempt_amount, zero_rated_amount, tax_amount, total, due_date)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'tax_invoice', ${input.customerPartyId},
                'integration test', 'NPR', 100, 0, 100, 0, 0, 0, 100, '2027-12-31')
        RETURNING id
      `);
      const originalId = original.rows[0]!.id;
      await tx.execute(sql`
        UPDATE app.invoices
           SET status = 'issued', number = ${`INV-T-${randomUUID().slice(0, 8)}`}, seq = ${seq},
               fiscal_year = '2083/84', issue_date = '2026-12-01', issue_date_bs = '2083-08-15',
               issued_at = now(), fx_rate = 1, fx_source = null, fx_date = null, amount_npr = 100,
               seller_snapshot = '{"legalName":"Techrida"}'::jsonb,
               buyer_snapshot = '{"legalName":"Buyer"}'::jsonb,
               content_hash = decode(repeat('ab', 32), 'hex')
         WHERE id = ${originalId}
      `);
      const credit = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.invoices
          (tenant_id, organization_id, kind, status, customer_party_id, original_invoice_id, note_reason,
           currency, subtotal, discount_amount, taxable_vat_amount, exempt_amount, zero_rated_amount,
           tax_amount, total)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'credit_note', ${input.status ?? 'draft'},
                ${input.customerPartyId}, ${originalId}, 'Goods returned', 'NPR', 0, 0, 0, 0, 0, 0, 0)
        RETURNING id
      `);
      return credit.rows[0]!.id;
    });

  return {
    ownerPool: base.ownerPool,
    scopeA,
    scopeB,
    users,
    service,
    read,
    adjustments: base.service,
    posting: base.posting,
    availability,
    warehouseId,
    shelfId,
    quarantineId,
    categoryId: base.categoryId,
    customerPartyId,
    customerName,
    otherCustomerPartyId,
    orderSeed,
    items: { cab: base.items.cab, phn: base.items.phn },
    as,
    useScope: (scope) => base.useScope(scope),
    run,
    today,
    dispatchedDelivery,
    cleanFile: (ownerId) => base.file(ownerId, 'clean'),
    act: (adjustmentId, action, comment) => base.act(adjustmentId, action, comment),
    seedCreditNote,
  };
}
