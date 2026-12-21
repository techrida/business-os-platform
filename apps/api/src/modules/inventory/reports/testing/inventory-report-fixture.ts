import { randomUUID } from 'node:crypto';

import type { AccessScope, Permission, RoleKey } from '@bos/contracts';
import {
  createDb,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type Db as PackageDb,
  type FixturePool,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';

import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx } from '../../../../platform/db/tx';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { InventoryReportsCaller } from '../inventory-reports.caller';
import { InventoryReportsService } from '../inventory-reports.service';

const now = new Date('2026-11-20T04:00:00.000Z');

type UserKey = 'warehouse' | 'finance' | 'sales';
type Scope = { tenantId: string; organizationId: string };

export interface InventoryReportFixture {
  testDb: TestDatabase;
  db: Db;
  ownerPool: FixturePool;
  appPool: FixturePool;
  scopeA: Scope;
  scopeB: Scope;
  users: Record<UserKey, string>;
  ids: {
    cab: string;
    phn: string;
    ink: string;
    w1: string;
    w2: string;
    main: string;
    quarantine: string;
    main2: string;
    customer: string;
    vendor: string;
    dispatchedOrder: string;
    dispatchedCabLine: string;
    reservedOrder: string;
    reservedSalesOrder: string;
    taxCode: string;
  };
  ledger: StockLedgerService;
  caller: InventoryReportsCaller;
  gate: Pick<DeliveryGate, 'status'>;
  service: InventoryReportsService;
  as(user: UserKey): void;
  asEntityB(): void;
  insertMoreStock(count: number, prefix?: string): Promise<void>;
  countedDb(statements: string[]): { db: Db; close: () => Promise<void> };
  close(): Promise<void>;
}

/** The fixture builds ordinary rows in a throwaway database and exercises reads through the real RLS roles. */
export async function createInventoryReportFixture(): Promise<InventoryReportFixture> {
  const testDb = await createTestDatabase();
  const ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
  const appHandle = createDb(testDb.appNoRlsUrl, { max: 6 });
  const ownerPool = ownerHandle.pool;
  const appPool = appHandle.pool;
  // The API intentionally uses Drizzle without a schema type; its modules issue typed raw SQL queries.
  const db = asApiDb(appHandle.db);
  const tenant = await createTenantWithEntity(ownerPool, { name: 'Inventory report entity A' });
  const scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const entityBId = randomUUID();
  const entityBCode = `IRB${entityBId.slice(0, 6).toUpperCase()}`;
  const system = systemActor('inventory-report-fixture');
  await withTx(db, scopeA, system, async (tx) => {
    await tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
      VALUES (${entityBId}, ${scopeA.tenantId}, ${entityBId}, ${entityBCode}, 'Inventory report entity B', 'Inventory report entity B', false)`);
  });
  const scopeB = { tenantId: tenant.tenantId, organizationId: entityBId };
  const users = {
    warehouse: (
      await createStaffUser(ownerPool, {
        tenantId: tenant.tenantId,
        organizationId: tenant.organizationId,
        idpOrgId: tenant.idpOrgId,
        roleKeys: ['warehouse'],
      })
    ).userId,
    finance: (
      await createStaffUser(ownerPool, {
        tenantId: tenant.tenantId,
        organizationId: tenant.organizationId,
        idpOrgId: tenant.idpOrgId,
        roleKeys: ['finance'],
      })
    ).userId,
    sales: (
      await createStaffUser(ownerPool, {
        tenantId: tenant.tenantId,
        organizationId: tenant.organizationId,
        idpOrgId: tenant.idpOrgId,
        roleKeys: ['sales'],
      })
    ).userId,
  };

  let activeUser: UserKey = 'finance';
  let activeScope = scopeA;
  let grantPermissions = new Map<Permission, AccessScope>();
  const grantsFor = (user: UserKey): ReadonlyMap<Permission, AccessScope> => {
    const grants = new Map<Permission, AccessScope>();
    if (user === 'warehouse' || user === 'finance') {
      grants.set('inventory.report.read', 'all');
      grants.set('inventory.stock.read', 'all');
    }
    if (user === 'finance') grants.set('inventory.cost.read', 'all');
    return grants;
  };
  const caller = {
    current: () => {
      const userId = users[activeUser];
      return {
        scope: activeScope,
        actor: { kind: 'user' as const, id: userId, correlationId: 'inventory-report-test' },
        principal: {
          userId,
          zitadelUserId: `fixture-${userId}`,
          ...activeScope,
          orgKind: 'staff' as const,
          partyId: null,
          idpOrgId: tenant.idpOrgId,
          roles: [] as RoleKey[],
          departmentId: null,
          status: 'active' as const,
          grants: grantPermissions,
        } satisfies Principal,
      };
    },
  } as InventoryReportsCaller;
  const as = (user: UserKey): void => {
    activeUser = user;
    grantPermissions = new Map(grantsFor(user));
    activeScope = scopeA;
  };
  const asEntityB = (): void => {
    activeScope = scopeB;
  };

  const customerParty = await createParty(ownerPool, {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
    kind: 'customer',
    code: `IRC${randomUUID().slice(0, 7).toUpperCase()}`,
  });
  const vendorParty = await createParty(ownerPool, {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
    kind: 'vendor',
    code: `IRV${randomUUID().slice(0, 7).toUpperCase()}`,
  });
  const ids: InventoryReportFixture['ids'] = {
    cab: randomUUID(),
    phn: randomUUID(),
    ink: randomUUID(),
    w1: randomUUID(),
    w2: randomUUID(),
    main: randomUUID(),
    quarantine: randomUUID(),
    main2: randomUUID(),
    customer: customerParty.partyId,
    vendor: vendorParty.partyId,
    dispatchedOrder: randomUUID(),
    dispatchedCabLine: randomUUID(),
    reservedOrder: randomUUID(),
    reservedSalesOrder: randomUUID(),
    taxCode: randomUUID(),
  };

  const departmentId = randomUUID();
  const costCenterId = randomUUID();
  const vendorAccountId = randomUUID();
  const purchaseRequestId = randomUUID();
  const purchaseOrderId = randomUUID();
  const purchaseOrderLineId = randomUUID();
  const receiptId = randomUUID();
  const receiptLineId = randomUUID();
  let cabPhnLineIds: string[] = [];
  let dispatchedPhnLineId = '';
  let reservedOrderId = ids.reservedOrder;

  await withTx(db, scopeA, system, async (tx) => {
    await tx.execute(sql`INSERT INTO app.sales_units (id, tenant_id, code)
      VALUES (${randomUUID()}, ${scopeA.tenantId}, 'pcs')`);
    const unitResult = await tx.execute<{ id: string }>(
      sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
    );
    const unitId = unitResult.rows[0]?.id;
    if (!unitId) throw new Error('fixture: sales unit was not created');
    const hw = randomUUID();
    const con = randomUUID();
    await tx.execute(sql`INSERT INTO app.catalog_categories (id, tenant_id, code, name)
      VALUES (${hw}, ${scopeA.tenantId}, 'HW', 'Hardware'), (${con}, ${scopeA.tenantId}, 'CON', 'Consumables')`);
    for (const [id, code, name, tracking, categoryId] of [
      [ids.cab, 'CAB', 'Cable', 'none', hw],
      [ids.phn, 'PHN', 'Phone', 'serial', hw],
      [ids.ink, 'INK', 'Ink', 'batch', con],
    ]) {
      await tx.execute(sql`INSERT INTO app.catalog_items (id, tenant_id, code, name, item_type, tracking, category_id, unit_id, status)
        VALUES (${id}, ${scopeA.tenantId}, ${code}, ${name}, 'stock', ${tracking}, ${categoryId}, ${unitId}, 'active')`);
    }
    await tx.execute(sql`INSERT INTO app.warehouses (id, tenant_id, organization_id, code, name)
      VALUES (${ids.w1}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'W1', 'Warehouse 1'),
             (${ids.w2}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'W2', 'Warehouse 2')`);
    await tx.execute(sql`INSERT INTO app.warehouse_locations (id, tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${ids.main}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.w1}, 'MAIN', 'Main', 'storage'),
             (${ids.quarantine}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.w1}, 'QUAR', 'Quarantine', 'quarantine'),
             (${ids.main2}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.w2}, 'MAIN2', 'Main 2', 'storage')`);
    await tx.execute(sql`UPDATE app.parties
      SET legal_name = 'Report Customer', country = 'NP', address_line = 'Test street 1', address_city = 'Kathmandu'
      WHERE tenant_id = ${scopeA.tenantId} AND id = ${ids.customer}`);
    await tx.execute(sql`INSERT INTO app.customers (id, tenant_id, relationship)
      VALUES (${ids.customer}, ${scopeA.tenantId}, 'active')`);
    await tx.execute(sql`UPDATE app.parties
      SET legal_name = 'Report Vendor', pan_vat_no = '987654321'
      WHERE tenant_id = ${scopeA.tenantId} AND id = ${ids.vendor}`);
    await tx.execute(sql`INSERT INTO app.vendors (id, tenant_id, status, created_by)
      VALUES (${ids.vendor}, ${scopeA.tenantId}, 'draft', ${users.finance})`);
    await tx.execute(sql`INSERT INTO app.vendor_accounts (id, tenant_id, organization_id, vendor_id, default_currency, active)
      VALUES (${vendorAccountId}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.vendor}, 'NPR', true)`);
    await tx.execute(sql`INSERT INTO app.tax_codes (id, tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${ids.taxCode}, ${scopeA.tenantId}, 'IR-VAT', 'Inventory report tax', 'exempt', 0, true, '2026-01-01')`);
    await tx.execute(sql`INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'IR-OPP-1', 'Inventory report opportunity', ${ids.customer}, ${users.sales}, 'qualified')`);
    await tx.execute(sql`INSERT INTO app.departments (id, tenant_id, organization_id, name)
      VALUES (${departmentId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'Inventory report')`);
    await tx.execute(sql`INSERT INTO app.cost_centers (id, tenant_id, organization_id, code, name, active)
      VALUES (${costCenterId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'IR', 'Inventory report', true)`);
    await tx.execute(sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency, estimated_total)
      VALUES (${purchaseRequestId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'goods', ${departmentId}, ${users.finance}, ${costCenterId}, 'Report fixture source', '2026-11-30', 'IR', 'NPR', 0)`);
    await tx.execute(sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, status, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, current_version, created_by)
      VALUES (${purchaseOrderId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'PO-REPORT-1', 1, '2083/84', ${purchaseRequestId}, ${ids.vendor}, 'NPR', 'draft', 30, 2000, 1, 2000, 'base', 0, ${users.finance})`);
    await tx.execute(sql`INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${purchaseRequestId}, 1, 'Report fixture cable', 'pcs', 20, 100, 2000)`);
    const prLine = await tx.execute<{ id: string }>(
      sql`SELECT id FROM app.purchase_request_lines WHERE tenant_id = ${scopeA.tenantId} AND purchase_request_id = ${purchaseRequestId} AND line_no = 1`,
    );
    await tx.execute(sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total)
      VALUES (${purchaseOrderLineId}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${purchaseOrderId}, ${purchaseRequestId}, 1, ${prLine.rows[0]?.id ?? null}, 'goods', 'Report fixture cable', 'pcs', 20, 100, ${ids.taxCode}, 2000, 0, 2000)`);
    await tx.execute(sql`INSERT INTO app.receipts (id, tenant_id, organization_id, number, number_seq, fiscal_year, purchase_order_id, kind, received_at, status, created_by)
      VALUES (${receiptId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'GR-REPORT-1', 1, '2083/84', ${purchaseOrderId}, 'goods', '2026-11-20', 'draft', ${users.warehouse})`);
    await tx.execute(sql`INSERT INTO app.receipt_lines (id, tenant_id, organization_id, receipt_id, purchase_order_id, po_line_id, line_no, quantity)
      VALUES (${receiptLineId}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${receiptId}, ${purchaseOrderId}, ${purchaseOrderLineId}, 1, 4)`);
  });

  const ledger = new StockLedgerService(new SerialRegisterService());
  const postIn = (
    date: string,
    itemId: string,
    warehouseId: string,
    locationId: string,
    quantity: string,
    valueNpr: string,
    extra?: Record<string, unknown>,
  ) =>
    withTx(
      db,
      scopeA,
      { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
      (tx) =>
        ledger.postIn(
          tx,
          scopeA,
          { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
          {
            sourceType: 'receipt',
            sourceId: randomUUID(),
            occurredOn: date,
          },
          [
            {
              sourceLineId: randomUUID(),
              movementType: 'receipt',
              itemId,
              place: { warehouseId, locationId, batchId: null },
              quantity,
              valueNpr,
              ...extra,
            },
          ],
        ),
    );
  await postIn('2026-11-01', ids.cab, ids.w1, ids.main, '10', '1000.00');
  await postIn('2026-11-01', ids.phn, ids.w1, ids.main, '2', '1000.00', {
    newSerials: [
      { serialNo: 'P-1', costNpr: '500.00' },
      { serialNo: 'P-2', costNpr: '500.00' },
    ],
  });
  await withTx(
    db,
    scopeA,
    { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
    async (tx) => {
      const batchId = await ledger.ensureBatch(tx, scopeA, ids.ink, {
        batchNo: 'B-1',
        expiryOn: '2027-01-31',
        manufacturedOn: null,
        vendorId: null,
      });
      await ledger.postIn(
        tx,
        scopeA,
        { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
        {
          sourceType: 'receipt',
          sourceId: randomUUID(),
          occurredOn: '2026-11-01',
        },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId: ids.ink,
            place: { warehouseId: ids.w1, locationId: ids.main, batchId },
            quantity: '4',
            valueNpr: '400.00',
          },
        ],
      );
    },
  );
  await postIn('2026-11-10', ids.cab, ids.w2, ids.main2, '5', '650.00');

  let dispatchedSalesOrderId = '';
  let reservedSalesOrderId = '';
  await withTx(
    db,
    scopeA,
    { kind: 'user', id: users.sales, correlationId: 'inventory-report-seed' },
    async (tx) => {
      const opportunity = await tx.execute<{ id: string }>(
        sql`SELECT id FROM app.opportunities WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND number = 'IR-OPP-1'`,
      );
      const opportunityId = opportunity.rows[0]?.id;
      if (!opportunityId) throw new Error('fixture: opportunity was not created');
      const { insertConfirmedSalesOrder, insertDeliveryOrderLine } =
        await import('../../deliveries/testing/delivery-order-fixture');
      const dispatchedSalesOrder = await insertConfirmedSalesOrder(
        tx,
        scopeA,
        {
          customerPartyId: ids.customer,
          opportunityId,
          taxCodeId: ids.taxCode,
        },
        [
          { quantity: '3', supplyKind: 'goods', catalogItemId: ids.cab },
          { quantity: '1', supplyKind: 'goods', catalogItemId: ids.phn },
        ],
      );
      dispatchedSalesOrderId = dispatchedSalesOrder.salesOrderId;
      cabPhnLineIds = dispatchedSalesOrder.lineIds;
      const dispatch = await insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: dispatchedSalesOrderId,
        itemId: ids.cab,
        warehouseId: ids.w1,
        createdBy: users.warehouse,
        quantity: '3',
      });
      ids.dispatchedOrder = dispatch.deliveryOrderId;
      ids.dispatchedCabLine = dispatch.deliveryOrderLineId;
      const phnLine = await tx.execute<{
        id: string;
      }>(sql`INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id, sales_order_id, line_no, sales_order_line_id, item_id, quantity)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${dispatch.deliveryOrderId}, ${dispatchedSalesOrderId}, 2, ${cabPhnLineIds[1]}, ${ids.phn}, 1) RETURNING id`);
      dispatchedPhnLineId = phnLine.rows[0]?.id ?? '';

      const reservedSalesOrder = await insertConfirmedSalesOrder(
        tx,
        scopeA,
        {
          customerPartyId: ids.customer,
          opportunityId,
          taxCodeId: ids.taxCode,
        },
        [{ quantity: '3', supplyKind: 'goods', catalogItemId: ids.cab }],
      );
      reservedSalesOrderId = reservedSalesOrder.salesOrderId;
      const reserved = await insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: reservedSalesOrderId,
        itemId: ids.cab,
        warehouseId: ids.w1,
        createdBy: users.warehouse,
        quantity: '1',
      });
      reservedOrderId = reserved.deliveryOrderId;
      void reserved.deliveryOrderLineId;
    },
  );

  await withTx(
    db,
    scopeA,
    { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
    async (tx) => {
      const p1 = await tx.execute<{ id: string }>(sql`SELECT id FROM app.stock_serials
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND serial_no = 'P-1'`);
      await ledger.reserve(
        tx,
        scopeA,
        { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
        { sourceType: 'delivery_order', sourceId: ids.dispatchedOrder },
        [
          {
            sourceLineId: dispatchedPhnLineId,
            itemId: ids.phn,
            place: { warehouseId: ids.w1, locationId: ids.main, batchId: null },
            quantity: '1',
            serialIds: [p1.rows[0]?.id ?? ''],
          },
        ],
      );
      await ledger.postOut(
        tx,
        scopeA,
        { kind: 'user', id: users.warehouse, correlationId: 'inventory-report-seed' },
        {
          sourceType: 'delivery_order',
          sourceId: ids.dispatchedOrder,
          occurredOn: '2026-11-15',
        },
        [
          {
            sourceLineId: ids.dispatchedCabLine,
            itemId: ids.cab,
            movementType: 'delivery',
            place: { warehouseId: ids.w1, locationId: ids.main, batchId: null },
            quantity: '3',
          },
          {
            sourceLineId: dispatchedPhnLineId,
            itemId: ids.phn,
            movementType: 'delivery',
            place: { warehouseId: ids.w1, locationId: ids.main, batchId: null },
            quantity: '1',
            fromReservation: true,
            serialIds: [
              await (async () => {
                const found = await tx.execute<{ id: string }>(
                  sql`SELECT id FROM app.stock_serials WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND serial_no = 'P-1'`,
                );
                return found.rows[0]?.id ?? '';
              })(),
            ],
            delivery: {
              customerPartyId: ids.customer,
              salesOrderId: dispatchedSalesOrderId,
              projectId: null,
              deliveryOrderLineId: dispatchedPhnLineId,
              customerWarrantyUntil: '2026-12-31',
            },
          },
        ],
      );
      await tx.execute(sql`UPDATE app.delivery_order_lines SET location_id = ${ids.main}, cost_npr = 330
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${ids.dispatchedCabLine}`);
      await tx.execute(sql`UPDATE app.delivery_order_lines SET location_id = ${ids.main}, cost_npr = NULL
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${dispatchedPhnLineId}`);
      await tx.execute(sql`INSERT INTO app.delivery_order_serials (tenant_id, organization_id, delivery_order_line_id, serial_id)
      SELECT ${scopeA.tenantId}, ${scopeA.organizationId}, ${dispatchedPhnLineId}, id
      FROM app.stock_serials WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND serial_no = 'P-1'`);
      await tx.execute(sql`UPDATE app.delivery_orders SET status = 'dispatched', number = 'DO-REPORT-1', number_seq = 1, fiscal_year = '2083/84', dispatched_on = '2026-11-15', dispatched_at = '2026-11-15T04:00:00Z', dispatched_by = ${users.warehouse}
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${ids.dispatchedOrder}`);
      await tx.execute(sql`UPDATE app.delivery_orders SET status = 'reserved', number = 'DO-REPORT-2', number_seq = 2, fiscal_year = '2083/84', planned_on = '2026-11-20', hold_state = 'no_advance'
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${reservedOrderId}`);
    },
  );

  await withTx(db, scopeA, system, async (tx) => {
    const customerReturnId = randomUUID();
    const vendorReturnId = randomUUID();
    await tx.execute(sql`INSERT INTO app.stock_returns (id, tenant_id, organization_id, kind, delivery_order_id, party_id, party_kind, warehouse_id, reason, status, number, number_seq, fiscal_year, received_on, received_at, created_by, created_at)
      VALUES (${customerReturnId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'customer', ${ids.dispatchedOrder}, ${ids.customer}, 'customer', ${ids.w1}, 'Damaged carton', 'received', 'RMA-REPORT-1', 1, '2083/84', '2026-11-18', '2026-11-18T04:00:00Z', ${users.warehouse}, '2026-11-18T04:00:00Z')`);
    await tx.execute(sql`INSERT INTO app.stock_return_lines (tenant_id, organization_id, stock_return_id, line_no, delivery_order_line_id, item_id, quantity, value_npr, location_id)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${customerReturnId}, 1, ${ids.dispatchedCabLine}, ${ids.cab}, 1, 110, ${ids.quarantine})`);
    await tx.execute(sql`INSERT INTO app.stock_returns (id, tenant_id, organization_id, kind, purchase_order_id, party_id, party_kind, warehouse_id, reason, status, number, number_seq, fiscal_year, dispatched_on, dispatched_at, created_by, created_at)
      VALUES (${vendorReturnId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'vendor', ${purchaseOrderId}, ${ids.vendor}, 'vendor', ${ids.w1}, 'Supplier recall', 'dispatched', 'RTV-REPORT-1', 1, '2083/84', '2026-11-19', '2026-11-19T04:00:00Z', ${users.warehouse}, '2026-11-19T04:00:00Z')`);
    await tx.execute(sql`INSERT INTO app.stock_return_lines (tenant_id, organization_id, stock_return_id, line_no, receipt_line_id, item_id, quantity, value_npr, billed_value_npr, unbilled_value_npr, location_id)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${vendorReturnId}, 1, ${receiptLineId}, ${ids.cab}, 1, 330, 100, 230, ${ids.main})`);

    const countingId = randomUUID();
    const closedId = randomUUID();
    await tx.execute(sql`INSERT INTO app.stock_counts (id, tenant_id, organization_id, number, number_seq, fiscal_year, warehouse_id, scope, status, started_at, started_by, created_by)
      VALUES (${countingId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'CNT-REPORT-1', 1, '2083/84', ${ids.w1}, '{"kind":"all"}'::jsonb, 'counting', '2026-11-10T04:00:00Z', ${users.warehouse}, ${users.warehouse})`);
    await tx.execute(sql`INSERT INTO app.stock_counts (id, tenant_id, organization_id, number, number_seq, fiscal_year, warehouse_id, scope, status, started_at, started_by, closed_at, created_by)
      VALUES (${closedId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'CNT-REPORT-2', 2, '2083/84', ${ids.w1}, '{"kind":"all"}'::jsonb, 'closed', '2026-11-11T04:00:00Z', ${users.warehouse}, '2026-11-13T04:00:00Z', ${users.warehouse})`);
    await tx.execute(sql`UPDATE app.stock_counts SET submitted_at = '2026-11-12T04:00:00Z', submitted_by = ${users.warehouse}, reviewed_by = ${users.finance}, reviewed_at = '2026-11-13T04:00:00Z'
      WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${closedId}`);
    await tx.execute(sql`INSERT INTO app.stock_count_lines (tenant_id, organization_id, stock_count_id, item_id, location_id, system_quantity, counted_quantity, variance_quantity, variance_value_npr, counted_at, counted_by)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${closedId}, ${ids.cab}, ${ids.main}, 10, 9, -1, -110, '2026-11-12T04:00:00Z', ${users.warehouse}),
             (${scopeA.tenantId}, ${scopeA.organizationId}, ${closedId}, ${ids.ink}, ${ids.main}, 4, 4, 0, 0, '2026-11-12T04:00:00Z', ${users.warehouse})`);

    const reorderRule = randomUUID();
    const inkRule = randomUUID();
    await tx.execute(sql`INSERT INTO app.stock_reorder_rules (id, tenant_id, organization_id, item_id, warehouse_id, min_quantity, reorder_quantity, active)
      VALUES (${reorderRule}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.cab}, ${ids.w1}, 8, 10, true),
             (${inkRule}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${ids.ink}, ${ids.w1}, 1, 2, true)`);
    await tx.execute(sql`INSERT INTO app.stock_reorder_alerts (tenant_id, organization_id, rule_id, available_at_open, opened_at)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${reorderRule}, 7, '2026-11-16T04:00:00Z')`);
  });

  // Keep the query-count fixture's service independent of container wiring.
  const gate: Pick<DeliveryGate, 'status'> = {
    status: (_scope, salesOrderId) =>
      Promise.resolve({
        held: salesOrderId === reservedSalesOrderId,
        kind: null,
        reason: null,
        releasedBy: null,
        releasedAt: null,
      }),
  };
  const service = new InventoryReportsService(db, caller, gate as DeliveryGate, () => now);
  const insertMoreStock = async (count: number, prefix = 'MORE'): Promise<void> => {
    for (let index = 0; index < count; index += 1) {
      const itemId = randomUUID();
      const code = `${prefix}${index + 1}`;
      await withTx(db, scopeA, system, async (tx) => {
        await tx.execute(sql`INSERT INTO app.catalog_items (id, tenant_id, code, name, item_type, tracking, category_id, unit_id, status)
          SELECT ${itemId}, ${scopeA.tenantId}, ${code}, ${`Extra ${code}`}, 'stock', 'none', c.id, i.unit_id, 'active'
          FROM app.catalog_items i JOIN app.catalog_categories c ON c.tenant_id = i.tenant_id AND c.code = 'HW'
          WHERE i.tenant_id = ${scopeA.tenantId} AND i.id = ${ids.cab}`);
      });
      await postIn('2026-11-19', itemId, ids.w1, ids.main, '1', '10.00');
    }
  };
  const countedDb = (statements: string[]) => {
    const counted = createDb(testDb.appNoRlsUrl, {
      max: 2,
      logger: { logQuery: (query) => statements.push(query) },
    });
    return { db: asApiDb(counted.db), close: counted.close };
  };
  return {
    testDb,
    db,
    ownerPool,
    appPool,
    scopeA,
    scopeB,
    users,
    ids: {
      ...ids,
      reservedOrder: reservedOrderId,
      reservedSalesOrder: reservedSalesOrderId,
    },
    ledger,
    caller,
    gate,
    service,
    as,
    asEntityB,
    insertMoreStock,
    countedDb,
    async close() {
      await appHandle.close();
      await ownerHandle.close();
      await testDb.drop();
    },
  };
}

/** The API deliberately types Drizzle without a schema; fixtures only use its transaction and raw SQL APIs. */
function asApiDb(db: PackageDb): Db {
  return db as unknown as Db;
}
