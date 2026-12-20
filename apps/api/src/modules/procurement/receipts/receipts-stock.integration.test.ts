// Goods receipt posting integration tests for S26. Real Postgres, migrations, stock ledger, posting events and audit;
// the request context and authorization decision use the same deterministic fixture shape as receipts.integration.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  stockMovements,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { can } from '../../../platform/authz/can';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { AuditService } from '../../../platform/audit/audit.service';
import { EventsService } from '../../../platform/events/events.service';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { LedgerService } from '../../ledger/ledger.service';
import type { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import { SerialRegisterService } from '../../inventory/stock/serials/serial-register.service';
import { LedgerStockPostingAdapter } from '../../inventory/stock/stock-posting.adapter';
import { StockLedgerService } from '../../inventory/stock/stock-ledger.service';
import { StockReceivingAdapter } from '../../inventory/stock/receiving.adapter';
import { VendorDeliveryNoticesService } from '../../portal-vendor/delivery-notices/vendor-delivery-notices.service';
import type { CreateReceiptBody } from './receipt.rules';
import { ReceiptsService } from './receipts.service';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let departmentA = '';
let vendorId = '';
let taxCodeId = '';
let unitId = '';
let categoryId = '';
let cableId = '';
let routerId = '';
let pasteId = '';
let serviceKitId = '';
let warehouse1 = '';
let warehouse2 = '';
let main1 = '';
let shelf1 = '';
let main2 = '';
let warehouseB = '';
let mainB = '';
let cableReceiptId = '';
let cableLineId = '';
let serialReceiptId = '';
let serialReceiptNumber = '';
let serialLineId = '';
const U = { warehouse: '', requester: '', procurement: '' };

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { userId: string; role: RoleKey; scope: TxScope | null } = {
  userId: '',
  role: 'warehouse',
  scope: null,
};
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const warehouseActor = (): Actor => ({
  kind: 'user',
  id: current.userId,
  correlationId: 'test-corr',
});
const scopeNow = (): TxScope => current.scope ?? scopeA;
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
};

async function ownerRun<T extends Record<string, unknown>>(
  organizationId: string,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:s26-test', true),
              set_config('bos.correlation_id', $3, true), set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [scopeA.tenantId, organizationId, `s26-${randomUUID()}`],
    );
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result.rows as T[];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ownerRows<T extends Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await ownerPool.query<T>(text, params);
  return result.rows;
}

const runAsWarehouse = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, scopeA, warehouseActor(), fn);
const grantsAuthz = authz as unknown as AuthzService;
let service: ReceiptsService;
let notices: VendorDeliveryNoticesService;
const stockLedger = new StockLedgerService(new SerialRegisterService());

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 3 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await ownerRun(
    otherEntityId,
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, 'Other entity', $3, 'Other entity', false)`,
    [otherEntityId, scopeA.tenantId, `S26-${otherEntityId}`],
  );
  scopeB = { tenantId: scopeA.tenantId, organizationId: otherEntityId };

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.warehouse = await staff('warehouse');
  U.requester = await staff('operations_officer');
  U.procurement = await staff('procurement');
  departmentA = (await createDepartment(appPool, scopeA)).departmentId;
  const [tax] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
     VALUES ($1, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2024-01-01') RETURNING id`,
    [scopeA.tenantId],
  );
  taxCodeId = tax!.id;
  const party = await createParty(appPool, { tenantId: scopeA.tenantId, kind: 'vendor' });
  vendorId = party.partyId;
  const pan = randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
  await ownerRun(
    scopeA.organizationId,
    `UPDATE app.parties SET legal_name = 'S26 Test Vendor', pan_vat_no = $3, country = 'NP'
     WHERE tenant_id = $2 AND id = $1`,
    [vendorId, scopeA.tenantId, pan],
  );
  await ownerRun(
    scopeA.organizationId,
    `INSERT INTO app.vendors (id, tenant_id, created_by)
     VALUES ($1, $2, $3)`,
    [vendorId, scopeA.tenantId, U.procurement],
  );
  for (const scope of [scopeA, scopeB]) {
    await ownerRun(
      scope.organizationId,
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [scope.tenantId, scope.organizationId, vendorId],
    );
  }
  const [unit] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, 'pcs') RETURNING id`,
    [scopeA.tenantId],
  );
  unitId = unit!.id;
  const [category] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, 'CAT-HW', 'Hardware') RETURNING id`,
    [scopeA.tenantId],
  );
  categoryId = category!.id;
  const item = async (code: string, type: string, tracking: string) => {
    const [row] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
       VALUES ($1, $2, $2, $3, $4, $5, $6) RETURNING id`,
      [scopeA.tenantId, code, type, tracking, unitId, type === 'stock' ? categoryId : null],
    );
    return row!.id;
  };
  cableId = await item('CABLE', 'stock', 'none');
  routerId = await item('ROUTER', 'stock', 'serial');
  pasteId = await item('PASTE', 'stock', 'batch');
  serviceKitId = await item('SVC-KIT', 'non_stock', 'none');

  const warehouse = async (scope: TxScope, code: string, locations: string[]) => {
    const [row] = await ownerRun<{ id: string }>(
      scope.organizationId,
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
       VALUES ($1, $2, $3, $3, false) RETURNING id`,
      [scope.tenantId, scope.organizationId, code],
    );
    const locs: Record<string, string> = {};
    for (const loc of locations) {
      const [place] = await ownerRun<{ id: string }>(
        scope.organizationId,
        `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
         VALUES ($1, $2, $3, $4, $4, 'storage') RETURNING id`,
        [scope.tenantId, scope.organizationId, row!.id, loc],
      );
      locs[loc] = place!.id;
    }
    return { id: row!.id, locations: locs };
  };
  const w1 = await warehouse(scopeA, 'W1', ['MAIN', 'SHELF']);
  const w2 = await warehouse(scopeA, 'W2', ['MAIN']);
  const wb = await warehouse(scopeB, 'WB', ['MAIN']);
  warehouse1 = w1.id;
  main1 = w1.locations.MAIN!;
  shelf1 = w1.locations.SHELF!;
  warehouse2 = w2.id;
  main2 = w2.locations.MAIN!;
  warehouseB = wb.id;
  mainB = wb.locations.MAIN!;
  notices = new VendorDeliveryNoticesService(
    db,
    {} as DocumentsService,
    new AuditService(db),
    {} as VendorPortalCaller,
    {} as NotifyService,
  );
  service = new ReceiptsService(
    db,
    grantsAuthz,
    new AuditService(db),
    new NumberingService(),
    caller,
    () => now,
    undefined,
    new StockReceivingAdapter(stockLedger, new LedgerStockPostingAdapter(new LedgerService())),
    new EventsService(),
    notices,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.scope = null;
  as(U.warehouse, 'warehouse');
});

let sequence = 0;
const nextSequence = () => ++sequence;

interface StockPoLine {
  id: string;
  itemId?: string | null;
  kind?: 'goods' | 'service';
  quantity: string;
  price: string;
  requiresSerials?: boolean;
  label?: string;
}
interface StockPo {
  id: string;
  requestId: string;
  projectId: string;
  lines: StockPoLine[];
}

/** The request owns a real project row because purchase_requests.project_id has a same-entity FK. */
async function newStockPo(
  lines: Omit<StockPoLine, 'id'>[],
  options: { currency?: 'NPR' | 'USD'; fxRate?: string; status?: 'issued' | 'draft' } = {},
): Promise<StockPo> {
  const currency = options.currency ?? 'NPR';
  const fxRate = options.fxRate ?? '1';
  const status = options.status ?? 'issued';
  const seq = nextSequence();
  const projectId = randomUUID();
  await ownerRun(
    scopeA.organizationId,
    `INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type, project_manager_user_id, manual_reason)
     VALUES ($1, $2, $3, $4, 'S26 receipt project', 'manual', 'software', $5, 'S26 test fixture')`,
    [projectId, scopeA.tenantId, scopeA.organizationId, `S26-P-${seq}`, U.requester],
  );
  const costCenter = (await createCostCenter(appPool, scopeA)).costCenterId;
  const [request] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.purchase_requests
       (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
        project_id, justification, required_by, budget_code, currency)
     VALUES ($1, $2, $3, 'mixed', $4, $5, $6, $7, 'S26 goods receipt test', '2026-12-31', 'IT-2026', $8)
     RETURNING id`,
    [
      scopeA.tenantId,
      scopeA.organizationId,
      `PR-S26-${seq}`,
      departmentA,
      U.requester,
      costCenter,
      projectId,
      currency,
    ],
  );
  const total = lines.reduce((sum, line) => sum + Number(line.quantity) * Number(line.price), 0);
  const totalTax = Math.round(total * 0.13 * 100) / 100;
  const approvedTotal = total + totalTax;
  const totalNpr = Math.round(approvedTotal * Number(fxRate) * 100) / 100;
  const [po] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.purchase_orders
       (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, status,
        payment_terms_days, approved_total, fx_rate, fx_source, fx_date, approved_total_npr, approved_band,
        current_version, issued_at, issued_by, created_by)
     VALUES ($1, $2, $3, $4, '2083/84', $5, $6, $7, $8, 30, $9, $10, $11, $12, $13, 'base',
             CASE WHEN $8 = 'draft' THEN 0 ELSE 1 END, CASE WHEN $8 = 'draft' THEN NULL ELSE now() END,
             CASE WHEN $8 = 'draft' THEN NULL::uuid ELSE $14::uuid END, $14) RETURNING id`,
    [
      scopeA.tenantId,
      scopeA.organizationId,
      `PO-S26-${seq}`,
      seq,
      request!.id,
      vendorId,
      currency,
      status,
      approvedTotal.toFixed(2),
      fxRate,
      currency === 'NPR' ? null : 'bank',
      currency === 'NPR' ? null : '2026-11-01',
      totalNpr.toFixed(2),
      U.procurement,
    ],
  );
  const result: StockPoLine[] = [];
  for (const [index, line] of lines.entries()) {
    const gross = Number(line.quantity) * Number(line.price);
    const tax = Math.round(gross * 0.13 * 100) / 100;
    const [row] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.purchase_order_lines
         (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, kind, description, uom,
          ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pcs', $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [
        scopeA.tenantId,
        scopeA.organizationId,
        po!.id,
        request!.id,
        index + 1,
        line.kind ?? 'goods',
        line.label ?? `Stock line ${index + 1}`,
        line.quantity,
        line.price,
        taxCodeId,
        gross.toFixed(2),
        tax.toFixed(2),
        (gross + tax).toFixed(2),
        line.requiresSerials ?? false,
        line.itemId ?? null,
      ],
    );
    result.push({ ...line, id: row!.id });
  }
  return { id: po!.id, requestId: request!.id, projectId, lines: result };
}

const line = (po: StockPo, index = 0): StockPoLine => po.lines[index]!;
const createDraft = (
  po: StockPo,
  lines: CreateReceiptBody['lines'],
  options: {
    kind?: CreateReceiptBody['kind'];
    warehouseId?: string;
    receivedAt?: string;
    deliveryNoticeId?: string;
  } = {},
) =>
  service.create(
    {
      purchaseOrderId: po.id,
      kind: options.kind ?? 'goods',
      receivedAt: options.receivedAt ?? '2026-11-09',
      ...(options.warehouseId ? { warehouseId: options.warehouseId } : {}),
      ...(options.deliveryNoticeId ? { deliveryNoticeId: options.deliveryNoticeId } : {}),
      lines,
    },
    randomUUID(),
  );
const confirm = (receiptId: string, key = randomUUID()) => service.confirm(receiptId, key);
const reverse = (receiptId: string, reason = 'Wrong delivery note') =>
  service.reverse(receiptId, { reason }, randomUUID());

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const codeOf = (error: HttpException) => (error.getResponse() as { code?: string }).code;

describe('confirm posts stock', () => {
  it('a plain stock line raises stock at the PO value', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '10', price: '100.00' }]);
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '4', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const posted = await confirm(draft.id);
    cableReceiptId = posted.id;
    cableLineId = posted.lines[0]!.id;
    const [movement] = await ownerRows<{
      movement_type: string;
      quantity: string;
      value_npr: string;
      source_type: string;
      source_line_id: string;
    }>(
      `SELECT movement_type, quantity, value_npr, source_type, source_line_id FROM app.stock_movements WHERE source_id = $1`,
      [draft.id],
    );
    expect(movement).toEqual({
      movement_type: 'receipt',
      quantity: '4.0000',
      value_npr: '400.00',
      source_type: 'receipt',
      source_line_id: cableLineId,
    });
    const [storedLine] = await ownerRows<{ stock_value_npr: string }>(
      `SELECT stock_value_npr FROM app.receipt_lines WHERE id = $1`,
      [cableLineId],
    );
    expect(posted.lines[0]).toMatchObject({
      stockPosted: true,
      locationCode: 'MAIN',
    });
    expect(storedLine?.stock_value_npr).toBe('400.00');
    expect(posted).toMatchObject({ warehouseCode: 'W1' });
  });

  it('a foreign-currency line is valued at the PO rate', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '10', price: '10.00' }], {
      currency: 'USD',
      fxRate: '133.5',
    });
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '3', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const posted = await confirm(draft.id);
    const [movement] = await ownerRows<{ value_npr: string }>(
      `SELECT value_npr FROM app.stock_movements WHERE source_id = $1`,
      [draft.id],
    );
    expect(movement?.value_npr).toBe('4005.00');
    const [event] = await ownerRows<{
      payload: {
        currency: string;
        fxRate: string;
        components: {
          amount: string;
          amountNpr: string;
          link: { ownerId: string };
          dims: { projectId: string };
        }[];
      };
    }>(
      `SELECT payload FROM app.posting_events WHERE source_id = $1 AND event = 'supply.goods_receipt.confirmed'`,
      [draft.id],
    );
    expect(event?.payload).toMatchObject({
      currency: 'USD',
      fxRate: '133.500000',
      components: [
        {
          amount: '30.00',
          amountNpr: '4005.00',
          link: { ownerId: categoryId },
          dims: { projectId: po.projectId },
        },
      ],
    });
    const [storedLine] = await ownerRows<{ stock_value_npr: string }>(
      `SELECT stock_value_npr FROM app.receipt_lines WHERE id = $1`,
      [posted.lines[0]!.id],
    );
    expect(posted.lines[0]).toMatchObject({ stockPosted: true });
    expect(storedLine?.stock_value_npr).toBe('4005.00');
    await reverse(posted.id, 'Clear fixture stock after checking the PO currency value');
  });

  it('serial units come in with costs that sum to the line value', async () => {
    const po = await newStockPo([
      { itemId: routerId, quantity: '3', price: '1000.00', requiresSerials: true },
    ]);
    const draft = await createDraft(
      po,
      [
        {
          poLineId: line(po).id,
          quantity: '3',
          locationId: main1,
          serials: ['SN-1', 'SN-2', 'SN-3'].map((serialNo) => ({
            serialNo,
            warrantyUntil: '2027-01-01',
          })),
        },
      ],
      { warehouseId: warehouse1 },
    );
    const posted = await confirm(draft.id);
    serialReceiptId = posted.id;
    serialReceiptNumber = posted.number;
    serialLineId = posted.lines[0]!.id;
    const serialRows = await ownerRows<{
      serial_no: string;
      status: string;
      location_id: string;
      cost_npr: string;
      receipt_line_id: string;
      vendor_warranty_until: string;
    }>(
      `SELECT serial_no, status, location_id, cost_npr, receipt_line_id, vendor_warranty_until::text FROM app.stock_serials WHERE receipt_line_id = $1 ORDER BY serial_no`,
      [serialLineId],
    );
    expect(serialRows).toHaveLength(3);
    expect(serialRows.map((row) => row.status)).toEqual(['in_stock', 'in_stock', 'in_stock']);
    expect(serialRows.map((row) => row.location_id)).toEqual([main1, main1, main1]);
    expect(serialRows.reduce((sum, row) => sum + Number(row.cost_npr), 0)).toBe(3000);
    expect(serialRows.every((row) => row.vendor_warranty_until === '2027-01-01')).toBe(true);
    expect(serialRows.every((row) => row.receipt_line_id === serialLineId)).toBe(true);
  });

  it('batch rows become stock batches and movements that sum to the quantity', async () => {
    const po = await newStockPo([{ itemId: pasteId, quantity: '4', price: '250.00' }]);
    const draft = await createDraft(
      po,
      [
        {
          poLineId: line(po).id,
          quantity: '4',
          locationId: shelf1,
          batches: [
            { batchNo: 'B-1', quantity: '3', expiryOn: '2027-06-30' },
            { batchNo: 'B-2', quantity: '1' },
          ],
        },
      ],
      { warehouseId: warehouse1 },
    );
    const posted = await confirm(draft.id);
    const batches = await ownerRows<{ batch_no: string; expiry_on: string | null }>(
      `SELECT batch_no, expiry_on::text FROM app.stock_batches WHERE item_id = $1 ORDER BY batch_no`,
      [pasteId],
    );
    const movements = await ownerRows<{
      quantity: string;
      value_npr: string;
      batch_id: string | null;
    }>(
      `SELECT quantity, value_npr, batch_id FROM app.stock_movements WHERE source_id = $1 ORDER BY quantity DESC`,
      [draft.id],
    );
    const receiptBatches = await ownerRows<{ batch_no: string; quantity: string }>(
      `SELECT batch_no, quantity FROM app.receipt_line_batches WHERE receipt_line_id = $1 ORDER BY batch_no`,
      [posted.lines[0]!.id],
    );
    expect(batches).toEqual([
      { batch_no: 'B-1', expiry_on: '2027-06-30' },
      { batch_no: 'B-2', expiry_on: null },
    ]);
    expect(movements.map(({ quantity, value_npr }) => ({ quantity, value_npr }))).toEqual([
      { quantity: '3.0000', value_npr: '750.00' },
      { quantity: '1.0000', value_npr: '250.00' },
    ]);
    expect(movements.every((movement) => movement.batch_id !== null)).toBe(true);
    expect(receiptBatches).toEqual([
      { batch_no: 'B-1', quantity: '3.0000' },
      { batch_no: 'B-2', quantity: '1.0000' },
    ]);
    expect(posted.lines[0]?.batches).toEqual([
      { batchNo: 'B-1', quantity: '3.0000', expiryOn: '2027-06-30' },
      { batchNo: 'B-2', quantity: '1.0000', expiryOn: null },
    ]);
  });

  it('service, free-text and non-stock lines post nothing', async () => {
    const po = await newStockPo([
      { kind: 'service', quantity: '1', price: '1000.00', label: 'Installation' },
      { itemId: null, quantity: '2', price: '100.00', label: 'Free text goods' },
      { itemId: serviceKitId, quantity: '1', price: '200.00', label: 'Non-stock kit' },
    ]);
    const serviceDraft = await createDraft(po, [{ poLineId: line(po, 0).id, quantity: '1' }], {
      kind: 'service',
    });
    const serviceReceipt = await confirm(serviceDraft.id);
    const goodsDraft = await createDraft(po, [
      { poLineId: line(po, 1).id, quantity: '2' },
      { poLineId: line(po, 2).id, quantity: '1' },
    ]);
    const goodsReceipt = await confirm(goodsDraft.id);
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id IN ($1, $2)`, [
        serviceReceipt.id,
        goodsReceipt.id,
      ]),
    ).toHaveLength(0);
    expect(
      await ownerRows(`SELECT id FROM app.posting_events WHERE source_id IN ($1, $2)`, [
        serviceReceipt.id,
        goodsReceipt.id,
      ]),
    ).toHaveLength(0);
    expect(
      [...serviceReceipt.lines, ...goodsReceipt.lines].every(
        (receiptLine) => receiptLine.stockPosted === false,
      ),
    ).toBe(true);
    const domainRows = await ownerRows<{
      entity_id: string;
      payload: { lines: { itemId: string | null; quantity: string }[] };
    }>(
      `SELECT entity_id, payload FROM app.domain_events WHERE type = 'goods_receipt.confirmed' AND entity_id IN ($1, $2)`,
      [serviceReceipt.id, goodsReceipt.id],
    );
    expect(domainRows).toHaveLength(1);
    expect(domainRows[0]).toMatchObject({
      entity_id: goodsReceipt.id,
      payload: {
        lines: [
          { itemId: null, quantity: '2.0000' },
          { itemId: serviceKitId, quantity: '1.0000' },
        ],
      },
    });
  });

  it('a receipt confirmed before this unit stays as it was', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '10', price: '10.00' }]);
    const [receipt] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.receipts (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_order_id,
         kind, received_at, status, created_by, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, '2083/84', $5, 'goods', '2026-11-01', 'confirmed', $6, $6, now()) RETURNING id`,
      [scopeA.tenantId, scopeA.organizationId, 'GRN-S26-OLD-900001', 900001, po.id, U.warehouse],
    );
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.receipt_lines (tenant_id, organization_id, receipt_id, purchase_order_id, po_line_id, line_no, quantity)
       VALUES ($1, $2, $3, $4, $5, 1, '2')`,
      [scopeA.tenantId, scopeA.organizationId, receipt!.id, po.id, line(po).id],
    );
    const old = await service.get(receipt!.id);
    expect(old).toMatchObject({
      warehouseCode: null,
      lines: [{ stockPosted: false, locationCode: null }],
    });
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id = $1`, [receipt!.id]),
    ).toHaveLength(0);
    as(U.warehouse, 'warehouse');
    const reversal = await reverse(receipt!.id);
    expect(reversal.status).toBe('confirmed');
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id IN ($1, $2)`, [
        receipt!.id,
        reversal.id,
      ]),
    ).toHaveLength(0);
    expect(
      await ownerRows(`SELECT id FROM app.posting_events WHERE source_id IN ($1, $2)`, [
        receipt!.id,
        reversal.id,
      ]),
    ).toHaveLength(0);
  });

  it('records goods_receipt.confirmed and the audit meta', async () => {
    expect(cableReceiptId).not.toBe('');
    const events = await ownerRows<{
      type: string;
      payload: {
        receiptId: string;
        warehouseId: string;
        lines: { itemId: string | null; quantity: string }[];
      };
    }>(
      `SELECT type, payload FROM app.domain_events WHERE entity_id = $1 AND type = 'goods_receipt.confirmed'`,
      [cableReceiptId],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'goods_receipt.confirmed',
      payload: {
        receiptId: cableReceiptId,
        warehouseId: warehouse1,
        lines: [{ itemId: cableId, quantity: '4.0000' }],
      },
    });
    const audit = await ownerRows<{
      action: string;
      meta: { warehouseId: string; stockValueNpr: string };
    }>(
      `SELECT action, meta FROM audit.audit_events WHERE entity_type = 'receipts' AND entity_id = $1 AND action = 'procurement.receipt.confirmed'`,
      [cableReceiptId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'procurement.receipt.confirmed',
      meta: { warehouseId: warehouse1, stockValueNpr: '400.00' },
    });
  });
});

describe('stock field checks', () => {
  it('refuses a live serial with the receipt it came in on', async () => {
    const po = await newStockPo([
      { itemId: routerId, quantity: '2', price: '1000.00', requiresSerials: true },
    ]);
    const error = await httpErrorOf(
      createDraft(
        po,
        [
          {
            poLineId: line(po).id,
            quantity: '1',
            locationId: main1,
            serials: [{ serialNo: 'SN-2' }],
          },
        ],
        { warehouseId: warehouse1 },
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(codeOf(error)).toBe('serial_duplicate');
    expect((error.getResponse() as { message: string }).message).toBe(
      `Serial SN-2 is already in stock. It came in on receipt ${serialReceiptNumber}.`,
    );
  });

  it('refuses a location of another warehouse and a retired warehouse', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '2', price: '100.00' }]);
    const mismatch = await httpErrorOf(
      createDraft(po, [{ poLineId: line(po).id, quantity: '1', locationId: main2 }], {
        warehouseId: warehouse1,
      }),
    );
    expect(mismatch.getStatus()).toBe(404);
    expect((mismatch.getResponse() as { message: string }).message).toBe('Location not found');

    await ownerRun(
      scopeA.organizationId,
      `UPDATE app.warehouses SET status = 'retired', retired_at = now() WHERE id = $1`,
      [warehouse2],
    );
    const retired = await httpErrorOf(
      createDraft(po, [{ poLineId: line(po).id, quantity: '1', locationId: main2 }], {
        warehouseId: warehouse2,
      }),
    );
    expect(retired.getStatus()).toBe(404);
    expect((retired.getResponse() as { message: string }).message).toBe('Warehouse not found');

    const foreign = await httpErrorOf(
      createDraft(po, [{ poLineId: line(po).id, quantity: '1', locationId: mainB }], {
        warehouseId: warehouseB,
      }),
    );
    expect(foreign.getStatus()).toBe(404);
  });

  it('a draft saved before stock locations existed cannot be confirmed', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '2', price: '100.00' }]);
    const [receipt] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.receipts (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_order_id,
         kind, received_at, status, created_by)
       VALUES ($1, $2, $3, $4, '2083/84', $5, 'goods', '2026-11-09', 'draft', $6) RETURNING id`,
      [scopeA.tenantId, scopeA.organizationId, 'GRN-S26-LEGACY-900002', 900002, po.id, U.warehouse],
    );
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.receipt_lines (tenant_id, organization_id, receipt_id, purchase_order_id, po_line_id, line_no, quantity)
       VALUES ($1, $2, $3, $4, $5, 1, '1')`,
      [scopeA.tenantId, scopeA.organizationId, receipt!.id, po.id, line(po).id],
    );
    const error = await httpErrorOf(confirm(receipt!.id));
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('invalid_transition');
    expect((error.getResponse() as { message: string }).message).toBe(
      'This draft was saved before stock locations existed. Discard it and record it again.',
    );
    const [stored] = await ownerRows<{ status: string }>(
      `SELECT status FROM app.receipts WHERE id = $1`,
      [receipt!.id],
    );
    expect(stored?.status).toBe('draft');
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id = $1`, [receipt!.id]),
    ).toHaveLength(0);
  });

  it('starting from a delivery notice marks it received', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '2', price: '100.00' }]);
    const otherPo = await newStockPo([{ itemId: cableId, quantity: '2', price: '100.00' }]);
    const insertNotice = async (purchaseOrderId: string) => {
      const [row] = await ownerRun<{ id: string }>(
        scopeA.organizationId,
        `INSERT INTO app.vendor_delivery_notices
           (tenant_id, organization_id, purchase_order_id, vendor_party_id, vendor_reference, dispatched_on, submitted_by_user_id)
         VALUES ($1, $2, $3, $4, $5, '2026-11-01', $6) RETURNING id`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          purchaseOrderId,
          vendorId,
          `CH-${randomUUID().slice(0, 8)}`,
          U.procurement,
        ],
      );
      return row!.id;
    };
    const noticeId = await insertNotice(po.id);
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '1', locationId: main1 }],
      { warehouseId: warehouse1, deliveryNoticeId: noticeId },
    );
    const [notice] = await ownerRows<{ status: string; receipt_id: string | null }>(
      `SELECT status, receipt_id FROM app.vendor_delivery_notices WHERE id = $1`,
      [noticeId],
    );
    expect(notice).toEqual({ status: 'received', receipt_id: draft.id });
    expect(draft.deliveryNoticeId).toBe(noticeId);

    const otherNoticeId = await insertNotice(otherPo.id);
    const wrongPo = await httpErrorOf(
      createDraft(po, [{ poLineId: line(po).id, quantity: '1', locationId: main1 }], {
        warehouseId: warehouse1,
        deliveryNoticeId: otherNoticeId,
      }),
    );
    expect(wrongPo.getStatus()).toBe(404);
    expect((wrongPo.getResponse() as { message: string }).message).toBe(
      'Delivery notice not found',
    );
    expect(notices).toBeInstanceOf(VendorDeliveryNoticesService);
  });
});

describe('reversal', () => {
  it('takes the exact stock and serials back out', async () => {
    const cableReversal = await reverse(cableReceiptId);
    const serialReversal = await reverse(serialReceiptId);

    const movementRows = await ownerRows<{
      source_id: string;
      movement_type: string;
      quantity: string;
      value_npr: string;
      reverses_movement_id: string | null;
    }>(
      `SELECT source_id, movement_type, quantity, value_npr, reverses_movement_id
       FROM app.stock_movements WHERE source_id IN ($1, $2) ORDER BY source_id, movement_type`,
      [cableReversal.id, serialReversal.id],
    );
    expect(movementRows).toHaveLength(2);
    expect(movementRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_id: cableReversal.id,
          movement_type: 'receipt_reversal',
          quantity: '-4.0000',
          value_npr: '-400.00',
        }),
        expect.objectContaining({
          source_id: serialReversal.id,
          movement_type: 'receipt_reversal',
          quantity: '-3.0000',
          value_npr: '-3000.00',
        }),
      ]),
    );
    const originals = await ownerRows<{ id: string; source_id: string }>(
      `SELECT id, source_id FROM app.stock_movements WHERE source_id IN ($1, $2) AND movement_type = 'receipt'`,
      [cableReceiptId, serialReceiptId],
    );
    expect(movementRows.every((movement) => movement.reverses_movement_id !== null)).toBe(true);
    expect(movementRows.map((movement) => movement.reverses_movement_id).sort()).toEqual(
      originals.map((movement) => movement.id).sort(),
    );

    const serials = await ownerRows<{ status: string }>(
      `SELECT status FROM app.stock_serials WHERE receipt_line_id = $1 ORDER BY serial_no`,
      [serialLineId],
    );
    expect(serials).toHaveLength(3);
    expect(serials.every((serial) => serial.status === 'removed')).toBe(true);
    const balances = await ownerRows<{ item_id: string; quantity: string }>(
      `SELECT item_id, COALESCE(sum(quantity), 0)::text AS quantity FROM app.stock_balances
       WHERE item_id IN ($1, $2) AND location_id = $3 GROUP BY item_id`,
      [cableId, routerId, main1],
    );
    expect(new Map(balances.map((row) => [row.item_id, row.quantity]))).toEqual(
      new Map([
        [cableId, '0.0000'],
        [routerId, '0.0000'],
      ]),
    );

    const reversalLines = await ownerRows<{
      receipt_id: string;
      stock_value_npr: string;
      stock_posted: boolean;
    }>(
      `SELECT receipt_id, stock_value_npr, stock_posted FROM app.receipt_lines WHERE receipt_id IN ($1, $2) ORDER BY receipt_id`,
      [cableReversal.id, serialReversal.id],
    );
    expect(reversalLines).toEqual(
      expect.arrayContaining([
        { receipt_id: cableReversal.id, stock_value_npr: '-400.00', stock_posted: true },
        { receipt_id: serialReversal.id, stock_value_npr: '-3000.00', stock_posted: true },
      ]),
    );
    expect(cableReversal.lines[0]).toMatchObject({ stockPosted: true });
    const [event] = await ownerRows<{ event: string; payload: { reverses: { sourceId: string } } }>(
      `SELECT event, payload FROM app.posting_events WHERE source_id = $1 AND event = 'supply.goods_receipt.reversed'`,
      [cableReversal.id],
    );
    expect(event).toMatchObject({
      event: 'supply.goods_receipt.reversed',
      payload: { reverses: { sourceId: cableReceiptId } },
    });
  });

  it('refuses once the stock has moved', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '5', price: '100.00' }]);
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '4', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const received = await confirm(draft.id);
    await runAsWarehouse((tx) =>
      stockLedger.postOut(
        tx,
        scopeA,
        warehouseActor(),
        { sourceType: 'stock_issue', sourceId: randomUUID(), occurredOn: '2026-11-09' },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'issue',
            itemId: cableId,
            place: { warehouseId: warehouse1, locationId: main1, batchId: null },
            quantity: '1',
          },
        ],
      ),
    );

    const [before] = await ownerRows<{ next_value: string }>(
      `SELECT next_value::text FROM app.number_series WHERE tenant_id = $1 AND organization_id = $2 AND key = 'GRN' AND fiscal_year = '2083/84'`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    const error = await httpErrorOf(reverse(received.id));
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('stock_already_moved');
    const [after] = await ownerRows<{ status: string }>(
      `SELECT status FROM app.receipts WHERE id = $1`,
      [received.id],
    );
    expect(after?.status).toBe('confirmed');
    expect(
      await ownerRows(`SELECT id FROM app.receipts WHERE reverses_receipt_id = $1`, [received.id]),
    ).toHaveLength(0);
    const [unchanged] = await ownerRows<{ next_value: string }>(
      `SELECT next_value::text FROM app.number_series WHERE tenant_id = $1 AND organization_id = $2 AND key = 'GRN' AND fiscal_year = '2083/84'`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    expect(unchanged?.next_value).toBe(before?.next_value);

    const nextPo = await newStockPo([{ itemId: cableId, quantity: '2', price: '100.00' }]);
    const next = await createDraft(
      nextPo,
      [{ poLineId: line(nextPo).id, quantity: '1', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const [nextRow] = await ownerRows<{ number_seq: number }>(
      `SELECT number_seq FROM app.receipts WHERE id = $1`,
      [next.id],
    );
    expect(nextRow?.number_seq).toBe(Number(before?.next_value));
  });

  it('rechecks for movements after the stock locks are acquired', async () => {
    const lateMovementItemId = randomUUID();
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.catalog_items (id, tenant_id, code, name, item_type, tracking, unit_id, category_id)
       VALUES ($1, $2, $3, 'S26 race-test item', 'stock', 'none', $4, $5)`,
      [
        lateMovementItemId,
        scopeA.tenantId,
        `S26RACE-${randomUUID().slice(0, 8).toUpperCase()}`,
        unitId,
        categoryId,
      ],
    );
    const po = await newStockPo([{ itemId: lateMovementItemId, quantity: '5', price: '100.00' }]);
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '4', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const received = await confirm(draft.id);
    expect(
      await ownerRows<{ movement_type: string }>(
        `SELECT movement_type FROM app.stock_movements WHERE item_id = $1 ORDER BY movement_seq`,
        [lateMovementItemId],
      ),
    ).toEqual([{ movement_type: 'receipt' }]);
    const lateMovementSourceId = randomUUID();
    const originalPostOut = stockLedger.postOut.bind(stockLedger);
    let postOutCalled = false;
    const postOut = vi
      .spyOn(stockLedger, 'postOut')
      .mockImplementation(async (tx, scope, actor, doc, lines) => {
        postOutCalled = true;
        await tx.insert(stockMovements).values({
          ...scope,
          itemId: lateMovementItemId,
          warehouseId: null,
          locationId: null,
          batchId: null,
          movementType: 'revaluation',
          quantity: '0.0000',
          valueNpr: '0.00',
          occurredOn: doc.occurredOn,
          sourceType: 'vendor_bill',
          sourceId: lateMovementSourceId,
          sourceLineId: randomUUID(),
          createdBy: actor.id,
        });
        return originalPostOut(tx, scope, actor, doc, lines);
      });

    let error: HttpException;
    try {
      error = await httpErrorOf(reverse(received.id));
    } finally {
      postOut.mockRestore();
    }

    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('stock_already_moved');
    expect(postOutCalled).toBe(true);
    const [unchanged] = await ownerRows<{ status: string }>(
      `SELECT status FROM app.receipts WHERE id = $1`,
      [received.id],
    );
    expect(unchanged?.status).toBe('confirmed');
    expect(
      await ownerRows(`SELECT id FROM app.receipts WHERE reverses_receipt_id = $1`, [received.id]),
    ).toHaveLength(0);
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id = $1`, [
        lateMovementSourceId,
      ]),
    ).toHaveLength(0);
    expect(
      await ownerRows(
        `SELECT id FROM app.stock_movements WHERE source_id = $1 AND movement_type = 'receipt_reversal'`,
        [received.id],
      ),
    ).toHaveLength(0);
  });
});

describe('replay and periods', () => {
  it('hands Finance the receipt once', async () => {
    const po = await newStockPo([{ itemId: cableId, quantity: '3', price: '100.00' }]);
    const draft = await createDraft(
      po,
      [{ poLineId: line(po).id, quantity: '2', locationId: main1 }],
      { warehouseId: warehouse1 },
    );
    const key = randomUUID();
    const first = await confirm(draft.id, key);
    const replay = await confirm(draft.id, key);
    expect(replay).toEqual(first);
    expect(
      await ownerRows(
        `SELECT id FROM app.stock_movements WHERE source_type = 'receipt' AND source_id = $1`,
        [draft.id],
      ),
    ).toHaveLength(1);
    expect(
      await ownerRows(
        `SELECT id FROM app.posting_events WHERE source_id = $1 AND event = 'supply.goods_receipt.confirmed'`,
        [draft.id],
      ),
    ).toHaveLength(1);

    const changedKey = await httpErrorOf(confirm(draft.id, randomUUID()));
    expect(changedKey.getStatus()).toBe(409);
    expect(codeOf(changedKey)).toBe('invalid_transition');
    expect(
      await ownerRows(
        `SELECT id FROM app.posting_events WHERE source_id = $1 AND event = 'supply.goods_receipt.confirmed'`,
        [draft.id],
      ),
    ).toHaveLength(1);
  });

  it('a receipt dated in a closed period rolls back with PERIOD_CLOSED', async () => {
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16')`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    const [year] = await ownerRows<{ id: string }>(
      `SELECT id FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2 AND label = '2083/84'`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    for (const period of [
      { periodNo: 1, bsMonth: 4, name: 'Shrawan 2083', start: '2026-07-17', end: '2026-08-16' },
      { periodNo: 2, bsMonth: 5, name: 'Bhadra 2083', start: '2026-08-17', end: '2026-09-16' },
    ]) {
      await ownerRun(
        scopeA.organizationId,
        `INSERT INTO app.fiscal_periods
           (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date,
            status, soft_closed_at, soft_closed_by, hard_closed_at, hard_closed_by)
         VALUES ($1, $2, $3, $4, 2083, $5, $6, $7, $8, 'hard_closed', now(), $9, now(), $9)`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          year!.id,
          period.periodNo,
          period.bsMonth,
          period.name,
          period.start,
          period.end,
          U.procurement,
        ],
      );
    }
    const po = await newStockPo([
      { itemId: routerId, quantity: '2', price: '500.00', requiresSerials: true },
    ]);
    const serialNo = `S26-CLOSED-${randomUUID().slice(0, 8)}`;
    const draft = await createDraft(
      po,
      [
        {
          poLineId: line(po).id,
          quantity: '1',
          locationId: main1,
          serials: [{ serialNo }],
        },
      ],
      { warehouseId: warehouse1, receivedAt: '2026-07-20' },
    );
    const error = await httpErrorOf(confirm(draft.id));
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('PERIOD_CLOSED');
    expect(error.getResponse()).toMatchObject({
      details: { periodName: 'Shrawan 2083', accountingDate: '2026-07-20' },
    });
    const [stored] = await ownerRows<{ status: string }>(
      `SELECT status FROM app.receipts WHERE id = $1`,
      [draft.id],
    );
    expect(stored?.status).toBe('draft');
    expect(
      await ownerRows(`SELECT id FROM app.stock_movements WHERE source_id = $1`, [draft.id]),
    ).toHaveLength(0);
    expect(
      await ownerRows(`SELECT id FROM app.stock_serials WHERE serial_no = $1`, [serialNo]),
    ).toHaveLength(0);
  });
});
