// Real-database fixture for the customer return service integration tests (P7 unit S34). One tenant with entity
// A, a second entity B, the people the story names, stock fixtures posted through the real ledger, a real
// ApprovalsService with a role directory, a real DocumentsService, a real SettingsService and a recording posting
// port. Values and references are created per call; one test database is shared by the file.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type ApprovalActionBody,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type PostingEventV2,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createDb,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { AuditService } from '../../../../platform/audit/audit.service';
import type { ResourceRef } from '../../../../platform/authz/can';
import type { Principal } from '../../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import { AUDIT_PORT, AUTHZ_PORT } from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { EventsService } from '../../../../platform/events/events.service';
import type { NotifyService } from '../../../../platform/notify/notify.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import { ApprovalsService } from '../../../approvals/requests.service';
import {
  drizzleStockAdjustmentHeadLoader,
  StockAdjustmentOwnerPolicy,
} from '../../adjustments/stock-adjustment-owner.policy';
import { STOCK_ADJUSTMENT_WORKFLOW_SPEC } from '../../adjustments/stock-adjustment.rules';
import { StockAdjustmentSubject } from '../../adjustments/stock-adjustment.subject';
import { StockAdjustmentsService } from '../../adjustments/stock-adjustments.service';
import type { StockPostingPort } from '../../ports/stock-posting.port';
import { StockAvailabilityAdapter } from '../../stock/read/stock-availability.adapter';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import type { StockPlace } from '../../stock/stock-ledger.types';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from '../../deliveries/testing/delivery-order-fixture';
import { CustomerReturnsService } from '../customer-returns.service';
import { StockReturnsCaller } from '../stock-returns.caller';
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

export interface RecordingPostingPort extends StockPostingPort {
  events: PostingEventV2[];
  failNext: Error | null;
}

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
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  scopeA: TxScope;
  scopeB: TxScope;
  idpOrgId: string;
  users: Record<FixturePerson | 'founder', string>;
  approverRoles: Partial<Record<RoleKey, string[]>>;
  approvals: ApprovalsService;
  audit: AuditService;
  settings: SettingsService;
  documents: DocumentsService;
  service: CustomerReturnsService;
  read: StockReturnsReadService;
  ledger: StockLedgerService;
  adjustments: StockAdjustmentsService;
  numbering: NumberingService;
  posting: RecordingPostingPort;
  availability: StockAvailabilityAdapter;
  warehouseId: string;
  main: StockPlace;
  shelfId: string;
  quarantineId: string;
  places: { main: StockPlace; shelf: StockPlace; quarantine: StockPlace };
  categoryId: string;
  customerPartyId: string;
  customerName: string;
  otherCustomerPartyId: string;
  otherCustomerName: string;
  orderSeed: { customerPartyId: string; opportunityId: string; taxCodeId: string };
  items: { cab: string; phn: string };
  as(person: FixturePerson | 'founder'): void;
  useScope(scope: TxScope): void;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  actor(): Actor;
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

interface SharedDb {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
}

let shared: SharedDb | null = null;

async function sharedDb(): Promise<SharedDb> {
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
  const { appPool, ownerPool, db } = await sharedDb();
  const tenant = await createTenantWithEntity(appPool);
  const scopeA: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const scopeB: TxScope = { tenantId: tenant.tenantId, organizationId: randomUUID() };

  const users = {} as Record<FixturePerson | 'founder', string>;
  for (const person of Object.keys(ROLE_OF) as (FixturePerson | 'founder')[]) {
    users[person] = (
      await createStaffUser(ownerPool, { ...tenant, roleKeys: [ROLE_OF[person]] })
    ).userId;
  }

  const current: {
    userId: string;
    person: FixturePerson | 'founder';
    scope: TxScope;
  } = { userId: users.sales, person: 'sales', scope: scopeA };
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...current.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: tenant.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: grantsOf(current.person),
  });
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: {
        kind: 'user' as const,
        id: current.userId,
        correlationId: 'stock-return-test',
      },
      principal: principalNow(),
    }),
  } as unknown as StockReturnsCaller;
  const as = (person: FixturePerson | 'founder') => {
    current.userId = users[person];
    current.person = person;
  };
  const useScope = (scope: TxScope) => {
    current.scope = scope;
  };

  const audit = new AuditService(db);
  const approverRoles: Partial<Record<RoleKey, string[]>> = {
    finance: [users.finance],
    management: [users.management],
  };
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) =>
      Promise.resolve(approverRoles[role] ?? []),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  const approvalsCaller = {
    current: () => {
      const c = caller.current();
      const roles = (Object.keys(approverRoles) as RoleKey[]).filter((r) =>
        (approverRoles[r] ?? []).includes(current.userId),
      );
      return { ...c, principal: { ...c.principal, roles } };
    },
  };
  const approvalsNotify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(
    db,
    audit,
    approvalsNotify,
    directory,
    approvalsCaller,
    () => new Date(),
  );
  const settings = new SettingsService(db);
  const numbering = new NumberingService();

  const authz = {
    assert(action: Permission, resource?: ResourceRef) {
      const scope = grantsOf(current.person).get(action);
      if (scope === undefined) {
        throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
      }
      if (resource !== undefined) {
        if (scope === 'own' && resource.ownerUserId !== current.userId) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'not_owner' });
        }
        if (resource.sodUserIds?.includes(current.userId) === true) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'separation_of_duties' });
        }
      }
    },
  };
  const nest = await Test.createTestingModule({
    providers: [
      DocumentsService,
      { provide: DB, useValue: db },
      { provide: AUTHZ_PORT, useValue: authz },
      { provide: AUDIT_PORT, useValue: audit },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const documents = nest.get(DocumentsService);
  documents.registerOwner(new StockAdjustmentOwnerPolicy(drizzleStockAdjustmentHeadLoader(db)));

  const notify = {
    notifyUser: vi.fn(() => Promise.resolve()),
    notifyRole: vi.fn(() => Promise.resolve()),
    nudge: vi.fn(() => Promise.resolve()),
  } as unknown as NotifyService;

  const posting: RecordingPostingPort = {
    events: [],
    failNext: null,
    post(_tx, _scope, _actor, event) {
      if (this.failNext) throw this.failNext;
      this.events.push(event);
      return Promise.resolve({ created: true, accountingDate: event.accountingDate });
    },
  };
  const ledger = new StockLedgerService(new SerialRegisterService());
  const adjustments = new StockAdjustmentsService(
    db,
    { current: () => caller.current() } as never,
    audit,
    approvals,
    numbering,
    settings,
    documents,
    notify,
    ledger,
    posting,
    new EventsService(),
  );
  approvals.registerSubject(new StockAdjustmentSubject(adjustments));

  const now = new Date();
  const read = new StockReturnsReadService(db, caller);
  const service = new CustomerReturnsService(
    db,
    caller,
    read,
    ledger,
    adjustments,
    numbering,
    audit,
    posting,
    () => now,
  );
  adjustments.registerDecidedHandler('return', (tx, scope, adjustment) =>
    service.onScrapDecided(tx, scope, adjustment),
  );
  const availability = new StockAvailabilityAdapter(db);

  const run = <T>(work: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA) =>
    withTx(db, scope, systemActor('returns-fixture'), work);
  const actor = (): Actor => ({
    kind: 'user',
    id: current.userId,
    correlationId: 'returns:' + randomUUID(),
  });
  const today = () => kathmanduDateString(now);

  // Entity B, so a test can read where no return exists.
  await run(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
      VALUES (${scopeB.organizationId}, ${scopeB.tenantId}, ${scopeB.organizationId},
              ${'E-' + randomUUID().slice(0, 8)}, 'Other entity', 'Other entity', false)
    `);
    await tx.execute(sql`
      INSERT INTO app.sales_units (tenant_id, code)
      VALUES (${scopeA.tenantId}, 'pcs') ON CONFLICT DO NOTHING
    `);
  });

  const orderSeed = {
    customerPartyId: '',
    opportunityId: '',
    taxCodeId: '',
  };
  // Customers.
  const customerName = 'Acme Returns Pvt. Ltd.';
  const otherCustomerName = 'Other Buyer Pvt. Ltd.';
  const { partyId: customerPartyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  const { partyId: otherCustomerPartyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  await run(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country,
                                 address_line, address_city)
      VALUES (${customerPartyId}, ${scopeA.tenantId}, ${`CUS-${customerPartyId.slice(0, 8)}`},
              ${customerName}, 'acme returns', 'NP', '1 Durbar Marg', 'Kathmandu'),
             (${otherCustomerPartyId}, ${scopeA.tenantId}, ${`CUS-${otherCustomerPartyId.slice(0, 8)}`},
              ${otherCustomerName}, 'other buyer', 'NP', '2 New Road', 'Kathmandu')
    `);
    const taxCode = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01')
      RETURNING id
    `);
    const opp = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`DEAL-${randomUUID().slice(0, 8)}`},
              'Acme website', ${customerPartyId}, ${users.sales}, 'qualified')
      RETURNING id
    `);
    orderSeed.taxCodeId = taxCode.rows[0]!.id;
    orderSeed.opportunityId = opp.rows[0]!.id;
  });

  orderSeed.customerPartyId = customerPartyId;

  // Stock: unit, category, items, warehouse with MAIN, SHELF and QUARANTINE.
  const warehouseId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W1', 'Return warehouse', true)
      RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const locationId = (code: string, kind: 'storage' | 'quarantine') =>
    run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind})
        RETURNING id
      `);
      return result.rows[0]!.id;
    });
  const mainId = await locationId('MAIN', 'storage');
  const shelfId = await locationId('SHELF', 'storage');
  const quarantineId = await locationId('QUARANTINE', 'quarantine');
  const main: StockPlace = { warehouseId, locationId: mainId, batchId: null };
  const places = {
    main,
    shelf: { warehouseId, locationId: shelfId, batchId: null },
    quarantine: { warehouseId, locationId: quarantineId, batchId: null },
  };

  const categoryId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.catalog_categories (tenant_id, code, name)
      VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const unitId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(
      sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
    );
    return result.rows[0]!.id;
  });
  const item = (code: string, tracking: 'none' | 'serial') =>
    run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${code + ' item'}, 'stock', ${tracking}, ${unitId}, ${categoryId})
        RETURNING id
      `);
      return result.rows[0]!.id;
    });
  const items = {
    cab: await item('CAB', 'none'),
    phn: await item('PHN', 'serial'),
  };

  const warehouseActor = (): Actor => ({
    kind: 'user',
    id: users.warehouse,
    correlationId: 'returns-fixture-stock',
  });
  const asUser = <T>(
    who: Actor,
    work: (tx: DbTransaction) => Promise<T>,
    scope: TxScope = scopeA,
  ): Promise<T> => withTx(db, scope, who, work);
  const receive = async (input: {
    itemId: string;
    quantity: string;
    valueNpr: string;
    serials?: { serialNo: string; costNpr: string }[];
  }) => {
    await asUser(warehouseActor(), (tx) =>
      ledger.postIn(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: today() },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId: input.itemId,
            place: main,
            quantity: input.quantity,
            valueNpr: input.valueNpr,
            ...(input.serials === undefined ? {} : { newSerials: input.serials }),
          },
        ],
      ),
    );
  };
  await receive({ itemId: items.cab, quantity: '10', valueNpr: '1000.00' });
  await receive({
    itemId: items.phn,
    quantity: '2',
    valueNpr: '1000.00',
    serials: [
      { serialNo: 'P-1', costNpr: '500.00' },
      { serialNo: 'P-2', costNpr: '500.00' },
    ],
  });

  let deliveryNumber = 0;
  const dispatchedDelivery = async (
    input: DispatchedDeliveryInput,
  ): Promise<DispatchedDelivery> => {
    deliveryNumber += 1;
    const n = deliveryNumber;
    return withTx(db, scopeA, warehouseActor(), async (tx) => {
      const phnCount = input.phnSerials.length;
      const order = await insertConfirmedSalesOrder(tx, scopeA, orderSeed, [
        { quantity: input.cabQuantity, supplyKind: 'goods', catalogItemId: items.cab },
        { quantity: String(phnCount || 1), supplyKind: 'goods', catalogItemId: items.phn },
      ]);
      const first = await insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: items.cab,
        warehouseId,
        createdBy: users.warehouse,
        quantity: input.cabQuantity,
      });
      const line2 = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.delivery_order_lines
          (tenant_id, organization_id, delivery_order_id, sales_order_id, line_no, sales_order_line_id,
           item_id, quantity)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${first.deliveryOrderId},
                ${order.salesOrderId}, 2, ${order.lineIds[1]}, ${items.phn}, ${String(phnCount || 1)})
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
                  AND item_id = ${items.phn} AND status = 'in_stock'
              `)
            ).rows;
      const serialIds = input.phnSerials.map((no) => {
        const row = serialRows.find((r) => r.serial_no === no);
        if (!row) throw new Error(`fixture: serial ${no} is not in stock`);
        return row.id;
      });

      await ledger.reserve(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'delivery_order', sourceId: first.deliveryOrderId },
        [
          {
            sourceLineId: first.deliveryOrderLineId,
            itemId: items.cab,
            place: main,
            quantity: input.cabQuantity,
            fromReservation: true,
          },
          ...(phnCount > 0
            ? [
                {
                  sourceLineId: phnLineId,
                  itemId: items.phn,
                  place: main,
                  quantity: String(phnCount),
                  serialIds,
                },
              ]
            : []),
        ],
      );
      const out = await ledger.postOut(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'delivery_order', sourceId: first.deliveryOrderId, occurredOn: today() },
        [
          {
            sourceLineId: first.deliveryOrderLineId,
            movementType: 'delivery',
            itemId: items.cab,
            place: main,
            quantity: input.cabQuantity,
            fromReservation: true,
          },
          ...(phnCount > 0
            ? [
                {
                  sourceLineId: phnLineId,
                  movementType: 'delivery' as const,
                  itemId: items.phn,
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
             SET location_id = ${mainId}, cost_npr = ${new Dec(movement.valueNpr).abs().toFixed(2)},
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

  const publishWorkflow = async (key: string, name: string, spec: unknown) => {
    const saved = { ...current };
    current.userId = users.founder;
    current.person = 'founder';
    const clock = () => new Date();
    const asApprovalsCaller: ConstructorParameters<typeof ApprovalsAdminService>[2] = caller;
    try {
      await new ApprovalsAdminService(db, audit, asApprovalsCaller, clock).createWorkflow({
        key,
        name,
        spec,
      });
      await new ApprovalsAdminService(db, audit, asSecondPerson(asApprovalsCaller), clock).publish(
        key,
        1,
        SKIP_LIVE_PUBLISHER_CHECK,
      );
    } finally {
      Object.assign(current, saved);
    }
  };
  await publishWorkflow('stock_adjustment', 'Stock adjustment', STOCK_ADJUSTMENT_WORKFLOW_SPEC);

  const cleanFile = async (ownerId: string) => {
    const documentId = randomUUID();
    await run(async (tx) => {
      await tx.execute(sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'stock_adjustment', ${ownerId})`);
      await tx.execute(sql`INSERT INTO app.document_versions
        (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, 'evidence.pdf',
                'application/pdf', 128, ${randomUUID()}, 'clean')`);
      await tx.execute(sql`UPDATE app.documents SET current_version_id =
        (SELECT id FROM app.document_versions WHERE document_id = ${documentId} ORDER BY version DESC LIMIT 1)
        WHERE id = ${documentId}`);
    });
    return documentId;
  };

  const act = async (
    adjustmentId: string,
    action: ApprovalActionBody['action'],
    comment = 'Checked',
  ) => {
    const view = await adjustments.get(adjustmentId);
    if (view.approvalRequestId === null) throw new Error('the adjustment has no approval request');
    const request = await approvals.get(view.approvalRequestId);
    return approvals.act(
      view.approvalRequestId,
      { action, expectedVersion: request.version, comment },
      randomUUID(),
    );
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
    appPool,
    ownerPool,
    db,
    scopeA,
    scopeB,
    idpOrgId: tenant.idpOrgId,
    users,
    approverRoles,
    approvals,
    audit,
    settings,
    documents,
    service,
    read,
    ledger,
    adjustments,
    numbering,
    posting,
    availability,
    warehouseId,
    main,
    shelfId,
    quarantineId,
    places,
    categoryId,
    customerPartyId,
    customerName,
    otherCustomerPartyId,
    otherCustomerName,
    orderSeed,
    items,
    as,
    useScope,
    run,
    actor,
    today,
    dispatchedDelivery,
    cleanFile,
    act,
    seedCreditNote,
  };
}
