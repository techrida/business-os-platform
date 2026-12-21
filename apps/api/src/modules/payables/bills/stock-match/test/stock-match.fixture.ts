// Real-database fixture for the stock match integration tests (P7 unit S27).
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  SUPPLY_DISPATCH_CONFIRMED,
  type Permission,
  type PostingComponent,
  type PostingEventV2,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createCostCenter,
  createDepartment,
  createStaffUser,
  glAccounts,
  glBooks,
  journalLines,
  scoped,
  stockAdjustments,
  vendorBillLines,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
// eslint-disable-next-line no-restricted-imports -- The S27 integration fixture reuses F07's harness, which takes this adapter.
import { drizzle } from 'drizzle-orm/node-postgres';

import { AuditService } from '../../../../../platform/audit/audit.service';
import type { AuthzService } from '../../../../../platform/authz/authz.service';
import { can } from '../../../../../platform/authz/can';
import type { Principal } from '../../../../../platform/authz/principal';
import type { UserDirectory } from '../../../../../platform/authz/user-directory';
import type { Db, DbTransaction } from '../../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../../platform/db/tx';
import { EventsService } from '../../../../../platform/events/events.service';
import { NumberingService } from '../../../../../platform/settings/numbering.service';
import { SettingsService } from '../../../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../../../approvals/admin.service';
import { ApprovalsService } from '../../../../approvals/requests.service';
import { GlStockValuationService } from '../../../../gl/stock-valuation/gl-stock-valuation.service';
import {
  createLoaderHarness,
  type LoaderHarness,
  type World,
} from '../../../../gl/loaders/test/harness';
import { createUnifiedGlWorld } from './unified-world';
import {
  configureOtherLanesFixture,
  linkAccount,
} from '../../../../gl/templates/test/other-lanes-fixture';
import { StockAdjustmentsService } from '../../../../inventory/adjustments/stock-adjustments.service';
import { SerialRegisterService } from '../../../../inventory/stock/serials/serial-register.service';
import { LedgerStockPostingAdapter } from '../../../../inventory/stock/stock-posting.adapter';
import { StockLedgerService } from '../../../../inventory/stock/stock-ledger.service';
import { StockReceivingAdapter } from '../../../../inventory/stock/receiving.adapter';
import { LedgerService } from '../../../../ledger/ledger.service';
import { ReceiptsService } from '../../../../procurement/receipts/receipts.service';
import { MatchExceptionSubject, VendorBillSubject } from '../../vendor-bill.subject';
import {
  MATCH_EXCEPTION_DOCUMENT_TYPE,
  MATCH_EXCEPTION_WORKFLOW_SPEC,
  VENDOR_BILL_DOCUMENT_TYPE,
  VENDOR_BILL_WORKFLOW_SPEC,
} from '../../vendor-bill.rules';
import { VendorBillsService } from '../../vendor-bills.service';
import { VendorCreditNotesService } from '../../vendor-credit-notes.service';
import { StockCloseReadService } from '../stock-close-read.service';
import {
  SKIP_LIVE_PUBLISHER_CHECK,
  asSecondPerson,
} from '../../../../../../test/support/second-person';
import { StockMatchValuationSource } from '../stock-match-valuation.source';
import { StockMatchService } from '../stock-match.service';

const NOW = new Date('2026-11-09T04:00:00Z');
const USERS = ['acct', 'acct2', 'fin', 'mgmt', 'founder', 'wh', 'req', 'proc'] as const;
type UserKey = (typeof USERS)[number];

const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export interface BillLineInput {
  poLineId?: string;
  quantity: string;
  unitPrice: string;
  taxCodeId?: string;
  accountId?: string | null;
}

export interface BillInput {
  poId?: string | null;
  lines: BillLineInput[];
  invoiceDate: string;
  currency?: 'NPR' | 'INR' | 'USD';
  fxRate?: string;
  fxSource?: string;
  fxDate?: string;
  vendorInvoiceNo?: string;
}

export interface S27WorldOptions {
  warehouse?: boolean;
  items?: boolean;
  links?: boolean;
}

export interface S27World {
  h: LoaderHarness;
  w: World;
  scope: TxScope;
  users: Record<UserKey, string>;
  categoryId: string;
  items: { CAB: string; PHN: string };
  warehouseId: string;
  mainLocationId: string;
  departmentId: string;
  costCenterId: string;
  startValuation(date: string): Promise<unknown>;
  activationId(): Promise<string>;
  activationLines(id: string): Promise<
    {
      itemId: string;
      quantityDelta: string;
      valueNpr: string;
      openingCase: string | null;
      expenseAccountId: string | null;
    }[]
  >;
  approveAdjustment(id: string): Promise<void>;
  receive(input: {
    item: string;
    quantity: string;
    unitPrice: string;
    receivedAt: string;
    serialNos?: string[];
    orderedQuantity?: string;
  }): Promise<{ poId: string; poLineId: string; receiptId: string; receiptLineId: string }>;
  receiveMore(
    poLineId: string,
    quantity: string,
    receivedAt: string,
    options?: { serialNos?: string[] },
  ): Promise<{ receiptId: string; receiptLineId: string }>;
  createBill(
    input: BillInput,
    options?: { submit?: boolean },
  ): Promise<{ billId: string; requestId: string | null; status: string }>;
  approveBillRequest(requestId: string): Promise<void>;
  bill(input: BillInput): Promise<string>;
  approveException(billId: string): Promise<void>;
  submitBill(billId: string): Promise<string>;
  voidBill(billId: string, reason?: string): Promise<unknown>;
  getBill(billId: string): Promise<unknown>;
  sell(item: string, quantity: string, on: string): Promise<void>;
  balances(): Promise<{ inventory: string; grni: string; expense: string; equity: string }>;
  closeCheck(cutoffDate: string): Promise<import('../stock-close-read.service').StockCloseCheck>;
  run<T>(work: (tx: DbTransaction) => Promise<T>, actor?: Actor): Promise<T>;
  actorOf(key: UserKey): Actor;
  rows<T extends Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T[]>;
  ownerRows<T extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  lineOf(billId: string, lineNo?: number): Promise<typeof vendorBillLines.$inferSelect>;
}

export interface S27Fixture {
  h: LoaderHarness;
  db: Db;
  audit: AuditService;
  ledger: LedgerService;
  stock: StockLedgerService;
  posting: LedgerStockPostingAdapter;
  adjustments: StockAdjustmentsService;
  valuation: GlStockValuationService;
  stockMatch: StockMatchService;
  source: StockMatchValuationSource;
  closeRead: StockCloseReadService;
  approvals: ApprovalsService;
  subject: VendorBillSubject;
  bills: VendorBillsService;
  receipts: ReceiptsService;
  newWorld(options?: S27WorldOptions): Promise<S27World>;
  stop(): Promise<void>;
}

async function httpErrorOf<T>(promise: Promise<T>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

export async function createS27Fixture(): Promise<S27Fixture> {
  const h = await createLoaderHarness(drizzle);
  configureOtherLanesFixture(h.db);
  const db = h.db;
  const audit = new AuditService(db);
  const ledger = h.ledger;
  const posting = new LedgerStockPostingAdapter(ledger);
  const stock = new StockLedgerService(new SerialRegisterService());
  const valuation = h.moduleRef.get(GlStockValuationService);
  const settings = new SettingsService(db);

  let active: { world: S27World; userId: string; role: RoleKey } | null = null;
  const caller = {
    current: () => {
      if (active === null) throw new Error('stock-match fixture: no active actor');
      const { world, userId, role } = active;
      const principal: Principal = {
        userId,
        zitadelUserId: `z-${userId}`,
        ...world.w.scope,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: world.w.idpOrgId,
        roles: [role],
        departmentId: null,
        status: 'active',
        grants: grantsOf(role),
      };
      return {
        scope: world.w.scope,
        actor: {
          kind: 'user' as const,
          id: userId,
          correlationId: `s27-test:${world.w.scope.organizationId}`,
        },
        principal,
      };
    },
  };
  const rolesByScope = new Map<string, Partial<Record<RoleKey, string[]>>>();
  const scopeKey = (scope: TxScope) => `${scope.tenantId}:${scope.organizationId}`;
  const directory = {
    userIdsWithRole: (_scope: unknown, role: RoleKey) =>
      Promise.resolve(rolesByScope.get(scopeKey(_scope as TxScope))?.[role] ?? []),
    resolve: () => Promise.resolve(null),
    emailOf: () => Promise.resolve(null),
  } as unknown as UserDirectory;
  const notify = {
    notifyUser: () => Promise.resolve(undefined),
    notifyRole: () => Promise.resolve(undefined),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const p = caller.current().principal;
      const decision = can(p, action, ref);
      if (!decision.allowed) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'Forbidden',
          reason: decision.reason,
        });
      }
    },
  } as unknown as AuthzService;

  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => NOW);
  const adjustments = new StockAdjustmentsService(
    db,
    caller,
    audit,
    approvals,
    new NumberingService(),
    settings,
    {} as never,
    {} as never,
    stock,
    posting,
    new EventsService(),
  );
  const stockMatch = new StockMatchService(stock, posting, adjustments, valuation, audit);
  const source = new StockMatchValuationSource();
  valuation.registerSource(source);
  source.bindActivation(stockMatch);
  const closeRead = new StockCloseReadService(db, valuation);
  const creditNotes = new VendorCreditNotesService(ledger);
  const subject = new VendorBillSubject(audit, () => NOW, ledger, creditNotes, stockMatch);
  approvals.registerSubject(subject);
  approvals.registerSubject(new MatchExceptionSubject(audit));
  const bills = new VendorBillsService(
    db,
    approvals,
    audit,
    settings,
    caller,
    () => NOW,
    ledger,
    new NumberingService(),
    undefined,
    creditNotes,
    stockMatch,
  );

  const receipts = new ReceiptsService(
    db,
    authz,
    audit,
    new NumberingService(),
    caller,
    () => NOW,
    undefined,
    new StockReceivingAdapter(stock, posting),
    new EventsService(),
  );

  let seq = 0;
  const nextSeq = () => {
    seq += 1;
    return seq;
  };

  const newWorld = async (options: S27WorldOptions = {}): Promise<S27World> => {
    const warehouseEnabled = options.warehouse ?? true;
    const itemsEnabled = options.items ?? true;
    const linksEnabled = options.links ?? true;
    const w = await createUnifiedGlWorld(h);
    await h.seedBooks(w);
    const scope = w.scope;
    const categoryId = randomUUID();
    if (linksEnabled) {
      await linkAccount(w, 'catalog_category', categoryId, 'inventory', 'INV-1');
      await linkAccount(w, 'catalog_category', categoryId, 'cogs', 'COGS-1');
    }
    const users = {} as Record<UserKey, string>;
    const roleOf: Record<UserKey, RoleKey> = {
      acct: 'accountant',
      acct2: 'accountant',
      fin: 'finance',
      mgmt: 'management',
      founder: 'founder',
      wh: 'warehouse',
      req: 'operations_officer',
      proc: 'procurement',
    };
    for (const key of USERS) {
      users[key] = (
        await createStaffUser(h.appPool, {
          ...scope,
          idpOrgId: w.idpOrgId,
          roleKeys: [roleOf[key]],
        })
      ).userId;
    }
    rolesByScope.set(scopeKey(scope), {
      accountant: [users.acct, users.acct2],
      finance: [users.fin],
      management: [users.mgmt],
      founder: [users.founder],
      warehouse: [users.wh],
      operations_officer: [users.req],
      procurement: [users.proc],
    });
    const departmentId = (await createDepartment(h.appPool, scope)).departmentId;
    const costCenterId = (await createCostCenter(h.appPool, scope)).costCenterId;

    let warehouseId = '';
    let mainLocationId = '';
    let cabId = '';
    let phnId = '';

    await withTx(db, scope, systemActor('s27-fixture'), async (tx) => {
      const unit = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.sales_units (tenant_id, code)
        VALUES (${scope.tenantId}, 'pcs') RETURNING id`);
      const unitId = unit.rows[0]!.id;
      if (itemsEnabled) {
        await tx.execute(sql`
          INSERT INTO app.catalog_categories (id, tenant_id, code, name)
          VALUES (${categoryId}::uuid, ${scope.tenantId}, 'HW', 'Hardware')`);
        const cab = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.catalog_items
            (tenant_id, code, name, item_type, tracking, unit_id, category_id)
          VALUES (${scope.tenantId}, 'CAB', 'Cable', 'stock', 'none', ${unitId}, ${categoryId}::uuid)
          RETURNING id`);
        cabId = cab.rows[0]!.id;
        const phn = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.catalog_items
            (tenant_id, code, name, item_type, tracking, unit_id, category_id)
          VALUES (${scope.tenantId}, 'PHN', 'Phone', 'stock', 'serial', ${unitId}, ${categoryId}::uuid)
          RETURNING id`);
        phnId = phn.rows[0]!.id;
      }
      if (warehouseEnabled) {
        const wh = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'W1', 'Main warehouse', true)
          RETURNING id`);
        warehouseId = wh.rows[0]!.id;
        const loc = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.warehouse_locations
            (tenant_id, organization_id, warehouse_id, code, name, kind)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'MAIN', 'Main', 'storage')
          RETURNING id`);
        mainLocationId = loc.rows[0]!.id;
      }
      await settings.set(tx, 'procurement.match.price_pct', '100');
      await settings.set(tx, 'procurement.match.price_npr', '1000000.00');
    });

    const world = {
      h,
      w,
      scope,
      users,
      categoryId,
      items: { CAB: cabId, PHN: phnId },
      warehouseId,
      mainLocationId,
      departmentId,
      costCenterId,
    } as S27World;

    const setActive = (key: UserKey, role: RoleKey) => {
      active = { world, userId: users[key], role };
    };
    const actorOf = (key: UserKey): Actor => ({
      kind: 'user',
      id: users[key],
      correlationId: `s27-test:${randomUUID()}`,
    });
    const run = <T>(work: (tx: DbTransaction) => Promise<T>, actor: Actor = actorOf('founder')) =>
      withTx(db, scope, actor, work);

    world.actorOf = actorOf;
    world.run = run;
    world.rows = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => {
      const result = await run((tx) => tx.execute(query));
      return result.rows as T[];
    };
    world.ownerRows = async <T extends Record<string, unknown>>(
      text: string,
      params: unknown[] = [],
    ) => {
      const result = await h.ownerPool.query(text, params);
      return result.rows as T[];
    };

    world.startValuation = async (date: string) => {
      setActive('founder', 'founder');
      return valuation.start(scope, actorOf('founder'), randomUUID(), {
        expectedVersion: 1,
        startDate: date,
      });
    };
    world.activationId = async () => {
      const rows = await world.rows<{ id: string }>(
        sql`SELECT id FROM app.stock_adjustments
             WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
               AND source = 'activation'`,
      );
      if (rows.length !== 1) {
        throw new Error(`expected one activation adjustment, found ${rows.length}`);
      }
      return rows[0]!.id;
    };
    world.activationLines = async (id: string) => {
      const rows = await world.rows<{
        item_id: string;
        quantity_delta: string;
        value_npr: string;
        opening_case: string | null;
        expense_account_id: string | null;
      }>(
        sql`SELECT item_id, quantity_delta, value_npr, opening_case, expense_account_id
              FROM app.stock_adjustment_lines
             WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
               AND stock_adjustment_id = ${id}
             ORDER BY line_no`,
      );
      return rows.map((row) => ({
        itemId: row.item_id,
        quantityDelta: row.quantity_delta,
        valueNpr: row.value_npr,
        openingCase: row.opening_case,
        expenseAccountId: row.expense_account_id,
      }));
    };
    world.approveAdjustment = async (id: string) => {
      const requestId = randomUUID();
      await run(async (tx) => {
        const workflow = await tx.execute<{ definition_id: string; version_id: string }>(sql`
          SELECT d.id AS definition_id, v.id AS version_id
            FROM app.workflow_definitions d
            JOIN app.workflow_versions v
              ON v.definition_id = d.id AND v.tenant_id = d.tenant_id
             AND v.organization_id = d.organization_id
           WHERE d.tenant_id = ${scope.tenantId} AND d.organization_id = ${scope.organizationId}
           LIMIT 1`);
        const row = workflow.rows[0];
        if (row === undefined) throw new Error('stock-match fixture: no workflow to attach');
        await tx.execute(sql`
          INSERT INTO app.approval_requests
            (id, tenant_id, organization_id, definition_id, workflow_version_id, document_type,
             document_id, document_number, title, snapshot, snapshot_sha256, facts, requester_user_id,
             sod_user_ids, status, current_seq, version, decided_at)
          VALUES (${requestId}, ${scope.tenantId}, ${scope.organizationId}, ${row.definition_id},
                  ${row.version_id}, 'stock_adjustment', ${id}, ${`ADJ-${id.slice(0, 8)}`},
                  'Stock valuation start', '{}'::jsonb, decode(repeat('ab', 32), 'hex'),
                  '{}'::jsonb, ${users.acct}, '{}'::uuid[], 'approved', 1, 1, now())`);
        await tx
          .update(stockAdjustments)
          .set({
            status: 'pending_approval',
            approvalRequestId: requestId,
            number: `ADJ-${id.slice(0, 8)}`,
            numberSeq: 1,
            fiscalYear: '2083/84',
          })
          .where(
            and(
              eq(stockAdjustments.tenantId, scope.tenantId),
              eq(stockAdjustments.organizationId, scope.organizationId),
              eq(stockAdjustments.id, id),
            ),
          );
      });
      await withTx(db, scope, actorOf('fin'), (tx) => adjustments.decide(tx, id, 'approved'));
    };
    world.lineOf = async (billId: string, lineNo = 1) => {
      const rows = await run((tx) =>
        tx
          .select()
          .from(vendorBillLines)
          .where(
            scoped(scope).where(
              vendorBillLines,
              and(eq(vendorBillLines.vendorBillId, billId), eq(vendorBillLines.lineNo, lineNo)),
            ),
          ),
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`bill ${billId} line ${lineNo} not found`);
      return row;
    };

    const ownerExecute = async <T extends Record<string, unknown>>(
      query: ReturnType<typeof sql>,
    ) => {
      const res = await run((tx) => tx.execute(query));
      return res.rows as T[];
    };

    const newStockPo = async (itemId: string, quantity: string, unitPrice: string) => {
      const n = nextSeq();
      const total = new Dec(quantity).times(new Dec(unitPrice));
      const tax = total.times('0.13').toDecimalPlaces(2);
      const taxCodeId = w.taxCodeCreditable;
      const [tracking] = await ownerExecute<{ tracking: string }>(
        sql`SELECT tracking FROM app.catalog_items WHERE tenant_id = ${scope.tenantId} AND id = ${itemId}`,
      );
      const requiresSerials = tracking?.tracking === 'serial';
      const pr = await run((tx) =>
        tx.execute<{ id: string }>(sql`
          INSERT INTO app.purchase_requests
            (tenant_id, organization_id, number, request_type, department_id, requester_user_id,
             cost_center_id, justification, required_by, budget_code, currency)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`PR-S27-${n}`}, 'goods', ${departmentId},
                  ${users.req}, ${costCenterId}, 'S27 stock purchase', '2026-12-31', 'S27', 'NPR')
          RETURNING id`),
      );
      const prId = pr.rows[0]!.id;
      const po = await run((tx) =>
        tx.execute<{ id: string }>(sql`
          INSERT INTO app.purchase_orders
            (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id,
             currency, status, payment_terms_days, approved_total, fx_rate, approved_total_npr,
             approved_band, current_version, issued_at, issued_by, created_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`PO-S27-${n}`}, ${n}, '2083/84',
                  ${prId}, ${w.vendorId}, 'NPR', 'issued', 30, ${total.plus(tax).toFixed(2)}, 1,
                  ${total.plus(tax).toFixed(2)}, 'base', 1, now(), ${users.proc}, ${users.proc})
          RETURNING id`),
      );
      const poId = po.rows[0]!.id;
      const poLine = await run((tx) =>
        tx.execute<{ id: string }>(sql`
          INSERT INTO app.purchase_order_lines
            (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, kind,
             description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount,
             line_total, requires_serials, item_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${poId}, ${prId}, 1, 'goods',
                  'S27 stock line', 'pcs', ${quantity}, ${unitPrice}, ${taxCodeId},
                  ${total.toFixed(2)}, ${tax.toFixed(2)}, ${total.plus(tax).toFixed(2)},
                  ${requiresSerials}, ${itemId})
          RETURNING id`),
      );
      return { poId, poLineId: poLine.rows[0]!.id };
    };

    world.receive = async (input) => {
      const ordered = input.orderedQuantity ?? input.quantity;
      const po = await newStockPo(input.item, ordered, input.unitPrice);
      setActive('wh', 'warehouse');
      const draft = await receipts.create(
        {
          purchaseOrderId: po.poId,
          kind: 'goods',
          receivedAt: input.receivedAt,
          warehouseId,
          lines: [
            {
              poLineId: po.poLineId,
              quantity: input.quantity,
              locationId: mainLocationId,
              ...(input.serialNos === undefined
                ? {}
                : { serials: input.serialNos.map((serialNo) => ({ serialNo })) }),
            },
          ],
        },
        randomUUID(),
      );
      setActive('wh', 'warehouse');
      const confirmed = await receipts.confirm(draft.id, randomUUID());
      return {
        poId: po.poId,
        poLineId: po.poLineId,
        receiptId: confirmed.id,
        receiptLineId: confirmed.lines[0]!.id,
      };
    };
    world.receiveMore = async (poLineId, quantity, receivedAt, options = {}) => {
      const [line] = await ownerExecute<{ purchase_order_id: string; item_id: string }>(
        sql`SELECT purchase_order_id, item_id FROM app.purchase_order_lines
             WHERE tenant_id = ${scope.tenantId} AND id = ${poLineId}`,
      );
      if (!line) throw new Error(`PO line ${poLineId} not found`);
      setActive('wh', 'warehouse');
      const draft = await receipts.create(
        {
          purchaseOrderId: line.purchase_order_id,
          kind: 'goods',
          receivedAt,
          warehouseId,
          lines: [
            {
              poLineId,
              quantity,
              locationId: mainLocationId,
              ...(options.serialNos === undefined
                ? {}
                : { serials: options.serialNos.map((serialNo) => ({ serialNo })) }),
            },
          ],
        },
        randomUUID(),
      );
      setActive('wh', 'warehouse');
      const confirmed = await receipts.confirm(draft.id, randomUUID());
      return { receiptId: confirmed.id, receiptLineId: confirmed.lines[0]!.id };
    };

    const makeDoc = async (): Promise<string> => {
      const row = await run((tx) =>
        tx.execute<{ id: string }>(sql`
          INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${w.vendorId})
          RETURNING id`),
      );
      const documentId = row.rows[0]!.id;
      await run((tx) =>
        tx.execute(sql`
          INSERT INTO app.document_versions
            (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
             storage_key, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'invoice.pdf',
                  'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`),
      );
      return documentId;
    };

    const versionOf = async (requestId: string): Promise<number> => {
      const rows = await run((tx) =>
        tx
          .select({ version: approvalRequests.version })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId)),
      );
      const row = rows[0];
      if (!row) throw new Error(`approval request ${requestId} not found`);
      return row.version;
    };

    world.createBill = async (input, opts = {}) => {
      setActive('acct', 'accountant');
      const currency = input.currency ?? 'NPR';
      const documentId = await makeDoc();
      const body = {
        vendorPartyId: w.vendorId,
        kind: 'bill' as const,
        vendorInvoiceNo: input.vendorInvoiceNo ?? `INV-${randomUUID().slice(0, 8)}`,
        invoiceDate: input.invoiceDate,
        currency,
        ...(input.poId ? { purchaseOrderId: input.poId } : {}),
        ...(currency === 'NPR'
          ? {}
          : {
              fxRate: input.fxRate ?? '133.00',
              fxSource: input.fxSource ?? 'bank',
              fxDate: input.fxDate ?? input.invoiceDate,
            }),
        documentId,
        lines: input.lines.map((l) => ({
          ...(l.poLineId === undefined ? {} : { poLineId: l.poLineId }),
          ...(l.accountId === undefined || l.accountId === null ? {} : { accountId: l.accountId }),
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          taxCodeId: l.taxCodeId ?? w.taxCodeCreditable,
        })),
      };
      const bill = await bills.create(body, randomUUID());
      let requestId: string | null = null;
      if (opts.submit !== false) {
        setActive('acct', 'accountant');
        const submitted = await bills.submit(bill.id, randomUUID());
        requestId = submitted.approvalRequestId ?? null;
      }
      return { billId: bill.id, requestId, status: bill.status };
    };

    world.approveBillRequest = async (requestId: string) => {
      setActive('acct2', 'accountant');
      await approvals.act(
        requestId,
        { action: 'approve', expectedVersion: await versionOf(requestId) },
        randomUUID(),
      );
      setActive('fin', 'finance');
      await approvals.act(
        requestId,
        { action: 'approve', expectedVersion: await versionOf(requestId) },
        randomUUID(),
      );
    };
    world.bill = async (input) => {
      const created = await world.createBill(input);
      if (created.requestId === null) throw new Error('bill submit returned no request');
      await world.approveBillRequest(created.requestId);
      return created.billId;
    };
    world.approveException = async (billId) => {
      setActive('acct', 'accountant');
      const exception = await bills.requestException(
        billId,
        { reason: 'S27 test over-bill' },
        randomUUID(),
      );
      const reqId = exception.approvalRequestId;
      if (reqId === null) throw new Error('match exception returned no request');
      setActive('fin', 'finance');
      await approvals.act(
        reqId,
        { action: 'approve', expectedVersion: await versionOf(reqId) },
        randomUUID(),
      );
    };
    world.submitBill = async (billId) => {
      setActive('acct', 'accountant');
      const submitted = await bills.submit(billId, randomUUID());
      if (submitted.approvalRequestId === null) throw new Error('submit returned no request');
      return submitted.approvalRequestId;
    };
    world.voidBill = async (billId, reason = 'S27 test void') => {
      setActive('acct', 'accountant');
      return bills.void(billId, { reason }, randomUUID());
    };
    world.getBill = async (billId) => {
      setActive('acct', 'accountant');
      return bills.get(billId);
    };

    world.sell = async (item, quantity, on) => {
      const actor = actorOf('founder');
      await withTx(db, scope, actor, async (tx) => {
        const sourceId = randomUUID();
        const posted = await stock.postOut(
          tx,
          scope,
          actor,
          { sourceType: 'delivery_order', sourceId, occurredOn: on },
          [
            {
              sourceLineId: randomUUID(),
              movementType: 'delivery',
              itemId: item,
              place: { warehouseId, locationId: mainLocationId, batchId: null },
              quantity,
            },
          ],
        );
        const value = posted
          .reduce((sum, movement) => sum.plus(movement.valueNpr), new Dec(0))
          .abs()
          .toFixed(2);
        const components: PostingComponent[] = [
          {
            key: 'cogs',
            amount: value,
            amountNpr: value,
            link: { ownerType: 'catalog_category', ownerId: categoryId },
          },
        ];
        const event: PostingEventV2 = {
          eventType: SUPPLY_DISPATCH_CONFIRMED,
          sourceType: 'delivery_order',
          sourceId,
          accountingDate: on,
          documentDate: on,
          documentNumber: 'DO-TEST',
          currency: 'NPR',
          fxRate: '1',
          party: { kind: 'customer', id: w.customerId },
          components,
        };
        await posting.post(tx, scope, actor, event);
      });
    };

    world.balances = async () => {
      await h.postAll(w);
      const [books] = await run((tx) =>
        tx
          .select({ generation: glBooks.currentGeneration })
          .from(glBooks)
          .where(
            and(
              eq(glBooks.tenantId, scope.tenantId),
              eq(glBooks.organizationId, scope.organizationId),
            ),
          ),
      );
      const generation = books?.generation ?? 1;
      const rows = await run((tx) =>
        tx
          .select({
            code: glAccounts.code,
            type: glAccounts.type,
            debit: journalLines.debitNpr,
            credit: journalLines.creditNpr,
          })
          .from(journalLines)
          .innerJoin(
            glAccounts,
            and(
              eq(glAccounts.tenantId, journalLines.tenantId),
              eq(glAccounts.organizationId, journalLines.organizationId),
              eq(glAccounts.id, journalLines.glAccountId),
            ),
          )
          .where(scoped(scope).where(journalLines, eq(journalLines.generation, generation))),
      );
      let inventory = new Dec(0);
      let grni = new Dec(0);
      let expense = new Dec(0);
      let equity = new Dec(0);
      for (const row of rows) {
        const debit = new Dec(row.debit);
        const credit = new Dec(row.credit);
        if (row.code === 'INV-1') inventory = inventory.plus(debit).minus(credit);
        if (row.code === 'R-grni') grni = grni.plus(credit).minus(debit);
        if (row.type === 'expense') expense = expense.plus(debit).minus(credit);
        if (row.code === 'R-opening_balance_equity') equity = equity.plus(credit).minus(debit);
      }
      return {
        inventory: inventory.toFixed(2),
        grni: grni.toFixed(2),
        expense: expense.toFixed(2),
        equity: equity.toFixed(2),
      };
    };
    world.closeCheck = (cutoffDate) => closeRead.closeCheck(scope, cutoffDate);

    return world;
  };

  // Publish the vendor bill workflow for each new world; set active scope during setup.
  const baseNewWorld = newWorld;
  const newWorldWithWorkflow: S27Fixture['newWorld'] = async (options) => {
    const world = await baseNewWorld(options);
    active = { world, userId: world.users.founder, role: 'founder' };
    const admin = new ApprovalsAdminService(db, audit, caller, () => NOW);
    const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => NOW);
    await admin.createWorkflow({
      key: VENDOR_BILL_DOCUMENT_TYPE,
      name: 'Vendor bill',
      spec: VENDOR_BILL_WORKFLOW_SPEC,
    });
    await publisher.publish(VENDOR_BILL_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
    await admin.createWorkflow({
      key: MATCH_EXCEPTION_DOCUMENT_TYPE,
      name: 'Match exception',
      spec: MATCH_EXCEPTION_WORKFLOW_SPEC,
    });
    await publisher.publish(MATCH_EXCEPTION_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
    return world;
  };

  return {
    h,
    db,
    audit,
    ledger,
    stock,
    posting,
    adjustments,
    valuation,
    stockMatch,
    source,
    closeRead,
    approvals,
    subject,
    bills,
    receipts,
    newWorld: newWorldWithWorkflow,
    stop: async () => {
      await h.stop();
    },
  };
}

export { httpErrorOf };
