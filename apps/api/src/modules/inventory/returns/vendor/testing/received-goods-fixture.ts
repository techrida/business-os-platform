// Real-database fixture for the vendor return service integration tests (P7 unit S35), composed over S32's
// stock adjustments fixture. One test database is shared by the file; each call seeds a fresh tenant.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type Permission, type RoleKey, type Scope } from '@bos/contracts';
import { createCostCenter, createParty, createStaffUser, type DbHandle } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthzService } from '../../../../../platform/authz/authz.service';
import type { DbTransaction } from '../../../../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../../../../platform/db/tx';
import { EventsService } from '../../../../../platform/events/events.service';
import { LedgerService } from '../../../../ledger/ledger.service';
import { ReceiptsService } from '../../../../procurement/receipts/receipts.service';
import { createStockAdjustmentsFixture } from '../../../adjustments/test/stock-adjustments.fixture';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from '../../../deliveries/testing/delivery-order-fixture';
import { StockReceivingAdapter } from '../../../stock/receiving.adapter';
import type { StockLedgerService } from '../../../stock/stock-ledger.service';
import type { StockPlace } from '../../../stock/stock-ledger.types';
import { LedgerStockPostingAdapter } from '../../../stock/stock-posting.adapter';
import type { RecordingPostingPort } from '../../../test/harness';
import { CustomerReturnsService } from '../../customer-returns.service';
import { StockReturnsReadService } from '../../stock-returns-read.service';
import { createSharedReturnsDb, insertReturnsLocation, roleGrantsWith } from '../../test/harness';
import { VendorReturnSourceService } from '../vendor-return-source.service';
import { VendorReturnsService } from '../vendor-returns.service';

export type FixturePerson = 'procurement' | 'warehouse' | 'finance';

const ROLE_OF: Record<FixturePerson, RoleKey> = {
  procurement: 'procurement',
  warehouse: 'warehouse',
  finance: 'finance',
};

const EXTRA_GRANTS: Record<FixturePerson, [Permission, Scope][]> = {
  procurement: [
    ['inventory.return.manage', 'all'],
    ['inventory.stock.read', 'all'],
  ],
  warehouse: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
    ['inventory.stock.move', 'all'],
  ],
  finance: [
    ['inventory.stock.read', 'all'],
    ['inventory.cost.read', 'all'],
  ],
};

const grantsOf = (person: FixturePerson): Map<Permission, Scope> =>
  roleGrantsWith(ROLE_OF[person], EXTRA_GRANTS[person]);

interface ReceiveGoodsInput {
  cabQuantity: string;
  cabUnitPrice: string;
  phnSerials: string[];
  phnUnitPrice: string;
  receivedAt?: string;
  purchaseOrderId?: string;
}

interface ReceivedGoods {
  purchaseOrderId: string;
  purchaseOrderNumber: string;
  receiptId: string;
  receiptNumber: string;
  cabPoLineId: string;
  phnPoLineId: string;
  cabReceiptLineId: string;
  phnReceiptLineId: string;
}

interface ApprovedBillInput {
  purchaseOrderId: string;
  poLineId: string;
  quantity: string;
  kind?: 'bill' | 'vendor_credit_note';
  status?: string;
  vendorId?: string;
  creditsBillId?: string;
}

export interface VendorReturnsFixture {
  ownerPool: DbHandle['pool'];
  scopeA: TxScope;
  scopeB: TxScope;
  service: VendorReturnsService;
  sources: VendorReturnSourceService;
  read: StockReturnsReadService;
  customerReturns: CustomerReturnsService;
  receipts: ReceiptsService;
  ledger: StockLedgerService;
  posting: RecordingPostingPort;
  warehouseId: string;
  mainId: string;
  quarantineId: string;
  otherMainId: string;
  places: { main: StockPlace; shelf: StockPlace; quarantine: StockPlace };
  categoryId: string;
  vendorId: string;
  vendorName: string;
  otherVendorId: string;
  items: { cab: string; phn: string; srv: string };
  as(person: FixturePerson): void;
  useScope(scope: TxScope): void;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  actor(): Actor;
  today(): string;
  createGoodsOrder(input: { cabUnitPrice: string; phnUnitPrice: string }): Promise<{
    purchaseOrderId: string;
    purchaseOrderNumber: string;
    cabPoLineId: string;
    phnPoLineId: string;
  }>;
  receiveGoods(input: ReceiveGoodsInput): Promise<ReceivedGoods>;
  approvedBill(input: ApprovedBillInput): Promise<string>;
  customerLineAwaitingVendor(phnSerial: string): Promise<{ returnId: string; lineId: string }>;
  serialId(serialNo: string): Promise<string>;
}

const sharedDb = createSharedReturnsDb();

export const closeReceivedGoodsFixture = (): Promise<void> => sharedDb.close();

export async function createReceivedGoodsFixture(): Promise<VendorReturnsFixture> {
  const existingDb = await sharedDb.get();
  const base = await createStockAdjustmentsFixture({
    existingDb,
    seedInitialStock: false,
    grantsForRole: (role) => {
      const person = (Object.keys(ROLE_OF) as FixturePerson[]).find((key) => ROLE_OF[key] === role);
      return grantsOf(person ?? 'finance');
    },
  });
  const { scopeA, scopeB, warehouseId, main, ownerPool, appPool, db } = base;
  const run: VendorReturnsFixture['run'] = (work, scope) => base.run(work, scope);
  const tenantRef = { ...scopeA, idpOrgId: base.idpOrgId };

  const users: Record<FixturePerson, string> = {
    procurement: (await createStaffUser(ownerPool, { ...tenantRef, roleKeys: ['procurement'] }))
      .userId,
    warehouse: (await createStaffUser(ownerPool, { ...tenantRef, roleKeys: ['warehouse'] })).userId,
    finance: base.users.finance,
  };

  let currentPerson: FixturePerson = 'warehouse';
  let currentScope: TxScope = scopeA;
  const as = (person: FixturePerson) => {
    currentPerson = person;
    base.setCaller(users[person], ROLE_OF[person], grantsOf(person));
  };
  const useScope = (scope: TxScope) => {
    currentScope = scope;
    base.useScope(scope);
  };
  as('warehouse');

  const ownerRun = async <T extends Record<string, unknown>>(
    organizationId: string,
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> => {
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:s35-test', true),
                set_config('bos.correlation_id', $3, true), set_config('bos.ip', '', true),
                set_config('bos.user_agent', '', true)`,
        [scopeA.tenantId, organizationId, `s35-${randomUUID()}`],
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
  };

  const now = new Date();
  const today = () => kathmanduDateString(now);

  const authz = {
    assert(action: Permission, resource?: { ownerUserId?: string; sodUserIds?: string[] }) {
      const scope = grantsOf(currentPerson).get(action);
      if (scope === undefined) {
        throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
      }
      if (resource !== undefined) {
        const userId = users[currentPerson];
        if (scope === 'own' && resource.ownerUserId !== userId) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'not_owner' });
        }
        if (resource.sodUserIds?.includes(userId) === true) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'separation_of_duties' });
        }
      }
    },
  };

  const stock = new StockReceivingAdapter(
    base.ledger,
    new LedgerStockPostingAdapter(new LedgerService()),
  );
  const receipts = new ReceiptsService(
    db,
    authz as unknown as AuthzService,
    base.audit,
    base.numbering,
    base.caller,
    () => now,
    undefined,
    stock,
    new EventsService(),
  );

  const costCenterA = (await createCostCenter(appPool, scopeA)).costCenterId;
  const customerParty = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  const vendorParty = await createParty(appPool, { tenantId: scopeA.tenantId, kind: 'vendor' });
  const otherVendorParty = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
  });

  const vendorName = 'S35 Test Vendor';
  const panOf = () => randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
  for (const [partyId, name] of [
    [vendorParty.partyId, vendorName],
    [otherVendorParty.partyId, 'S35 Other Vendor'],
  ] as const) {
    await ownerRun(
      scopeA.organizationId,
      `UPDATE app.parties SET legal_name = $3, pan_vat_no = $4, country = 'NP'
       WHERE tenant_id = $2 AND id = $1`,
      [partyId, scopeA.tenantId, name, panOf()],
    );
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.vendors (id, tenant_id, created_by)
       VALUES ($1, $2, $3)`,
      [partyId, scopeA.tenantId, users.procurement],
    );
    for (const scope of [scopeA, scopeB]) {
      await ownerRun(
        scope.organizationId,
        `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
         VALUES ($1, $2, $3, 'NPR')`,
        [scope.tenantId, scope.organizationId, partyId],
      );
    }
  }

  const [srvRow] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
     VALUES ($1, 'SRV', 'Service item', 'service', 'none', $2, NULL) RETURNING id`,
    [scopeA.tenantId, base.unitId],
  );
  const items = { cab: base.items.cab, phn: base.items.phn, srv: srvRow!.id };

  const shelfId = await insertReturnsLocation(run, scopeA, warehouseId, 'SHELF', 'storage');
  const quarantineId = await insertReturnsLocation(
    run,
    scopeA,
    warehouseId,
    'QUARANTINE',
    'quarantine',
  );
  const [w2Row] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
     VALUES ($1, $2, 'W2', 'W2', false) RETURNING id`,
    [scopeA.tenantId, scopeA.organizationId],
  );
  const otherMainId = await insertReturnsLocation(run, scopeA, w2Row!.id, 'MAIN', 'storage');
  const mainId = main.locationId;
  const places = {
    main,
    shelf: { warehouseId, locationId: shelfId, batchId: null },
    quarantine: { warehouseId, locationId: quarantineId, batchId: null },
  };

  // Customer order seed for A12's delivery.
  await ownerRun(
    scopeA.organizationId,
    `UPDATE app.parties
     SET legal_name = 'S35 Returns Customer', country = 'NP', address_line = '1 Durbar Marg', address_city = 'Kathmandu'
     WHERE tenant_id = $2 AND id = $1`,
    [customerParty.partyId, scopeA.tenantId],
  );
  await ownerRun(
    scopeA.organizationId,
    `INSERT INTO app.customers (id, tenant_id)
     VALUES ($1, $2)`,
    [customerParty.partyId, scopeA.tenantId],
  );
  const [oppRow] = await ownerRun<{ id: string }>(
    scopeA.organizationId,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
     VALUES ($1, $2, $3, 'S35 return opportunity', $4, $5, 'qualified') RETURNING id`,
    [
      scopeA.tenantId,
      scopeA.organizationId,
      `DEAL-${randomUUID().slice(0, 8)}`,
      customerParty.partyId,
      users.procurement,
    ],
  );
  const orderSeed = {
    customerPartyId: customerParty.partyId,
    opportunityId: oppRow!.id,
    taxCodeId: base.taxCodeId,
  };

  const read = new StockReturnsReadService(db, base.caller);
  const customerReturns = new CustomerReturnsService(
    db,
    base.caller,
    read,
    base.ledger,
    base.service,
    base.numbering,
    base.audit,
    base.posting,
    () => now,
  );
  const service = new VendorReturnsService(
    db,
    base.caller,
    read,
    customerReturns,
    base.ledger,
    base.numbering,
    base.audit,
    base.posting,
    () => now,
  );
  const sources = new VendorReturnSourceService(db, base.caller);

  let requestSequence = 0;
  const nextSequence = () => ++requestSequence;

  const createGoodsOrder = async (input: {
    cabUnitPrice: string;
    phnUnitPrice: string;
  }): Promise<{
    purchaseOrderId: string;
    purchaseOrderNumber: string;
    cabPoLineId: string;
    phnPoLineId: string;
  }> => {
    const seq = nextSequence();
    const projectId = randomUUID();
    await ownerRun(
      scopeA.organizationId,
      `INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type, project_manager_user_id, manual_reason)
       VALUES ($1, $2, $3, $4, 'S35 return project', 'manual', 'software', $5, 'S35 test fixture')`,
      [projectId, scopeA.tenantId, scopeA.organizationId, `S35-P-${seq}`, users.procurement],
    );
    const [request] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.purchase_requests
         (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
          project_id, justification, required_by, budget_code, currency)
       VALUES ($1, $2, $3, 'goods', $4, $5, $6, $7, 'S35 goods return test', '2030-12-31', 'S35', 'NPR')
       RETURNING id`,
      [
        scopeA.tenantId,
        scopeA.organizationId,
        `PR-S35-${seq}`,
        base.departmentId,
        users.procurement,
        costCenterA,
        projectId,
      ],
    );
    const cabGross = 100000 * Number(input.cabUnitPrice);
    const phnGross = 1000 * Number(input.phnUnitPrice);
    const gross = cabGross + phnGross;
    const tax = Math.round(gross * 0.13 * 100) / 100;
    const approvedTotal = gross + tax;
    const poNumber = `PO-S35-${seq}`;
    const [po] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `INSERT INTO app.purchase_orders
         (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, status,
          payment_terms_days, approved_total, fx_rate, fx_source, fx_date, approved_total_npr, approved_band,
          current_version, issued_at, issued_by, created_by)
       VALUES ($1, $2, $3, $4, '2083/84', $5, $6, 'NPR', 'issued', 30, $7, 1, NULL, NULL, $7, 'base',
               1, now(), $8, $8) RETURNING id`,
      [
        scopeA.tenantId,
        scopeA.organizationId,
        poNumber,
        100000 + seq,
        request!.id,
        vendorParty.partyId,
        approvedTotal.toFixed(2),
        users.procurement,
      ],
    );
    const line = async (
      lineNo: number,
      itemId: string,
      quantity: string,
      price: string,
      requiresSerials: boolean,
    ) => {
      const g = Number(quantity) * Number(price);
      const t = Math.round(g * 0.13 * 100) / 100;
      const [row] = await ownerRun<{ id: string }>(
        scopeA.organizationId,
        `INSERT INTO app.purchase_order_lines
           (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, kind, description, uom,
            ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
         VALUES ($1, $2, $3, $4, $5, 'goods', $6, 'pcs', $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          po!.id,
          request!.id,
          lineNo,
          lineNo === 1 ? 'Cable' : 'Phone',
          quantity,
          price,
          base.taxCodeId,
          g.toFixed(2),
          t.toFixed(2),
          (g + t).toFixed(2),
          requiresSerials,
          itemId,
        ],
      );
      return row!.id;
    };
    const cabPoLineId = await line(1, items.cab, '100000', input.cabUnitPrice, false);
    const phnPoLineId = await line(2, items.phn, '1000', input.phnUnitPrice, true);
    return { purchaseOrderId: po!.id, purchaseOrderNumber: poNumber, cabPoLineId, phnPoLineId };
  };

  const receiveGoods = async (input: ReceiveGoodsInput): Promise<ReceivedGoods> => {
    const savedPerson = currentPerson;
    const savedScope = currentScope;
    try {
      as('warehouse');
      useScope(scopeA);
      let order: {
        purchaseOrderId: string;
        purchaseOrderNumber: string;
        cabPoLineId: string;
        phnPoLineId: string;
      };
      if (input.purchaseOrderId === undefined) {
        order = await createGoodsOrder({
          cabUnitPrice: input.cabUnitPrice,
          phnUnitPrice: input.phnUnitPrice,
        });
      } else {
        const [poRow] = await ownerRun<{ number: string }>(
          scopeA.organizationId,
          `SELECT number FROM app.purchase_orders WHERE tenant_id = $1 AND id = $2`,
          [scopeA.tenantId, input.purchaseOrderId],
        );
        const [cab] = await ownerRun<{ id: string }>(
          scopeA.organizationId,
          `SELECT id FROM app.purchase_order_lines WHERE tenant_id = $1 AND organization_id = $2
             AND purchase_order_id = $3 AND line_no = 1`,
          [scopeA.tenantId, scopeA.organizationId, input.purchaseOrderId],
        );
        const [phn] = await ownerRun<{ id: string }>(
          scopeA.organizationId,
          `SELECT id FROM app.purchase_order_lines WHERE tenant_id = $1 AND organization_id = $2
             AND purchase_order_id = $3 AND line_no = 2`,
          [scopeA.tenantId, scopeA.organizationId, input.purchaseOrderId],
        );
        order = {
          purchaseOrderId: input.purchaseOrderId,
          purchaseOrderNumber: poRow!.number,
          cabPoLineId: cab!.id,
          phnPoLineId: phn!.id,
        };
      }
      const lines: {
        poLineId: string;
        quantity: string;
        locationId: string;
        serials?: { serialNo: string }[];
      }[] = [];
      if (new Dec(input.cabQuantity).greaterThan(0)) {
        lines.push({
          poLineId: order.cabPoLineId,
          quantity: input.cabQuantity,
          locationId: mainId,
        });
      }
      if (input.phnSerials.length > 0) {
        lines.push({
          poLineId: order.phnPoLineId,
          quantity: String(input.phnSerials.length),
          locationId: mainId,
          serials: input.phnSerials.map((serialNo) => ({ serialNo })),
        });
      }
      const draft = await receipts.create(
        {
          purchaseOrderId: order.purchaseOrderId,
          kind: 'goods',
          receivedAt: input.receivedAt ?? today(),
          warehouseId,
          lines,
        },
        randomUUID(),
      );
      const confirmed = await receipts.confirm(draft.id, randomUUID());
      const cabReceiptLine = confirmed.lines.find((l) => l.poLineId === order.cabPoLineId);
      const phnReceiptLine = confirmed.lines.find((l) => l.poLineId === order.phnPoLineId);
      return {
        purchaseOrderId: order.purchaseOrderId,
        purchaseOrderNumber: order.purchaseOrderNumber,
        receiptId: confirmed.id,
        receiptNumber: confirmed.number,
        cabPoLineId: order.cabPoLineId,
        phnPoLineId: order.phnPoLineId,
        cabReceiptLineId: cabReceiptLine?.id ?? '',
        phnReceiptLineId: phnReceiptLine?.id ?? '',
      };
    } finally {
      as(savedPerson);
      useScope(savedScope);
    }
  };

  const approvedBill = async (input: ApprovedBillInput): Promise<string> => {
    const vendorId = input.vendorId ?? vendorParty.partyId;
    const kind = input.kind ?? 'bill';
    const status = input.status ?? 'approved';
    let creditsBillId = input.creditsBillId ?? null;
    const insertBill = async (bill: {
      kind: 'bill' | 'vendor_credit_note';
      status: string;
      vendorId: string;
      purchaseOrderId: string | null;
      creditsBillId: string | null;
      quantity: string;
    }): Promise<string> => {
      const documentId = randomUUID();
      const invoiceNo = `BILL-${randomUUID().slice(0, 8)}`;
      const net = new Dec(bill.quantity).times(100).toFixed(2);
      return run(async (tx) => {
        await tx.execute(sql`
          INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
          VALUES (${documentId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'vendor_bill_intake', ${randomUUID()})
        `);
        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.vendor_bills
            (tenant_id, organization_id, kind, number, vendor_id, vendor_invoice_no, invoice_date, due_date,
             fiscal_year, currency, purchase_order_id, document_id, status, match_status, net_total, vat_total,
             tds_total, payable_total, fx_rate, fx_source, fx_date, payable_total_npr, entered_by, credits_bill_id,
             voided_by, voided_at, void_reason)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${bill.kind}, NULL, ${bill.vendorId}, ${invoiceNo},
                  '2026-12-01', '2027-01-01', '2083/84', 'NPR', ${bill.purchaseOrderId}, ${documentId}, ${bill.status},
                  'not_required', ${net}, 0, 0, ${net}, 1, NULL, NULL, ${net}, ${users.finance}, ${bill.creditsBillId},
                  ${bill.status === 'voided' ? users.finance : null},
                  ${bill.status === 'voided' ? sql`now()` : null},
                  ${bill.status === 'voided' ? 'Voided' : null})
          RETURNING id
        `);
        return inserted.rows[0]!.id;
      });
    };
    if (kind === 'vendor_credit_note' && creditsBillId === null) {
      creditsBillId = await insertBill({
        kind: 'bill',
        status: 'approved',
        vendorId,
        purchaseOrderId: null,
        creditsBillId: null,
        quantity: '1',
      });
    }
    const sameVendorAsOrder = vendorId === vendorParty.partyId;
    const billPurchaseOrderId = sameVendorAsOrder ? input.purchaseOrderId : null;
    const created = await insertBill({
      kind,
      status,
      vendorId,
      purchaseOrderId: billPurchaseOrderId,
      creditsBillId,
      quantity: input.quantity,
    });
    if (billPurchaseOrderId !== null) {
      const net = new Dec(input.quantity).times(100).toFixed(2);
      await run(async (tx) => {
        await tx.execute(sql`
          INSERT INTO app.vendor_bill_lines
            (tenant_id, organization_id, vendor_bill_id, purchase_order_id, po_line_id, line_no, description,
             account_id, quantity, unit_price, net_amount, tax_code_id, vat_amount, stock_matched)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${created}, ${billPurchaseOrderId},
                  ${input.poLineId}, 1, 'Fixture bill line', NULL, ${input.quantity}, 100, ${net},
                  ${base.taxCodeId}, 0, true)
        `);
      });
    }
    return created;
  };

  const serialId = async (serialNo: string): Promise<string> => {
    const [row] = await ownerRun<{ id: string }>(
      scopeA.organizationId,
      `SELECT id FROM app.stock_serials WHERE tenant_id = $1 AND organization_id = $2
         AND serial_no = $3 ORDER BY created_at DESC LIMIT 1`,
      [scopeA.tenantId, scopeA.organizationId, serialNo],
    );
    if (!row) throw new Error(`serial ${serialNo} not found`);
    return row.id;
  };

  let deliveryNumber = 0;
  const customerLineAwaitingVendor = async (
    phnSerial: string,
  ): Promise<{ returnId: string; lineId: string }> => {
    const savedPerson = currentPerson;
    const savedScope = currentScope;
    try {
      as('warehouse');
      useScope(scopeA);
      deliveryNumber += 1;
      const n = deliveryNumber;
      const sid = await serialId(phnSerial);
      const { deliveryOrderId, deliveryOrderLineId } = await withTx(
        db,
        scopeA,
        base.actor(),
        async (tx) => {
          const order = await insertConfirmedSalesOrder(tx, scopeA, orderSeed, [
            { quantity: '1', supplyKind: 'goods', catalogItemId: items.phn },
          ]);
          const first = await insertDeliveryOrderLine(tx, scopeA, {
            salesOrderId: order.salesOrderId,
            itemId: items.phn,
            warehouseId,
            createdBy: users.warehouse,
            quantity: '1',
          });
          await base.ledger.reserve(
            tx,
            scopeA,
            base.actor(),
            { sourceType: 'delivery_order', sourceId: first.deliveryOrderId },
            [
              {
                sourceLineId: first.deliveryOrderLineId,
                itemId: items.phn,
                place: main,
                quantity: '1',
                serialIds: [sid],
              },
            ],
          );
          const out = await base.ledger.postOut(
            tx,
            scopeA,
            base.actor(),
            { sourceType: 'delivery_order', sourceId: first.deliveryOrderId, occurredOn: today() },
            [
              {
                sourceLineId: first.deliveryOrderLineId,
                movementType: 'delivery',
                itemId: items.phn,
                place: main,
                quantity: '1',
                serialIds: [sid],
                fromReservation: true,
                delivery: {
                  customerPartyId: customerParty.partyId,
                  salesOrderId: order.salesOrderId,
                  projectId: null,
                  deliveryOrderLineId: first.deliveryOrderLineId,
                  customerWarrantyUntil: null,
                },
              },
            ],
          );
          const movement = out[0]!;
          await tx.execute(sql`
            UPDATE app.delivery_order_lines
               SET location_id = ${mainId}, cost_npr = ${new Dec(movement.valueNpr).abs().toFixed(2)},
                   updated_at = now()
             WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
               AND id = ${first.deliveryOrderLineId}
          `);
          await tx.execute(sql`
            INSERT INTO app.delivery_order_serials (tenant_id, organization_id, delivery_order_line_id, serial_id)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${first.deliveryOrderLineId}, ${sid})
          `);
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
            deliveryOrderLineId: first.deliveryOrderLineId,
          };
        },
      );
      as('procurement');
      let customerReturn = await customerReturns.create(
        {
          deliveryOrderId,
          reason: 'Returned to vendor',
          lines: [{ deliveryOrderLineId, quantity: '1', serialIds: [sid] }],
        },
        randomUUID(),
      );
      customerReturn = await customerReturns.authorise(
        customerReturn.id,
        { expectedVersion: customerReturn.version },
        randomUUID(),
      );
      as('warehouse');
      customerReturn = await customerReturns.receive(
        customerReturn.id,
        { expectedVersion: customerReturn.version, receivedOn: today() },
        randomUUID(),
      );
      const returnLine = customerReturn.lines[0]!;
      await customerReturns.dispose(
        customerReturn.id,
        returnLine.id,
        { disposition: 'return_to_vendor', expectedVersion: customerReturn.version },
        randomUUID(),
      );
      return { returnId: customerReturn.id, lineId: returnLine.id };
    } finally {
      as(savedPerson);
      useScope(savedScope);
    }
  };

  return {
    ownerPool,
    scopeA,
    scopeB,
    service,
    sources,
    read,
    customerReturns,
    receipts,
    ledger: base.ledger,
    posting: base.posting,
    warehouseId,
    mainId,
    quarantineId,
    otherMainId,
    places,
    categoryId: base.categoryId,
    vendorId: vendorParty.partyId,
    vendorName,
    otherVendorId: otherVendorParty.partyId,
    items,
    as,
    useScope,
    run,
    actor: () => base.actor(),
    today,
    createGoodsOrder,
    receiveGoods,
    approvedBill,
    customerLineAwaitingVendor,
    serialId,
  };
}
