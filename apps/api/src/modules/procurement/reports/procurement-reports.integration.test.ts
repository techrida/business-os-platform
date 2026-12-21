// Integration tests of the procurement reports and the Buying desk (P7 unit S12) on a real Postgres (Testcontainers,
// needs Docker in WSL). Real: migrations as bos_owner, queries as bos_app, the real ProcurementReportsService and its
// READ_ONLY transaction, PurchaseOrdersService and ReceiptsService (so the fixture orders are issued and received
// through the real routes), the real ApprovalsService with the `emergency_review` workflow published through
// ApprovalsAdminService, and Commercial's ReportsService with both modules' onModuleInit. Faked: notify, the role
// directory, the request context and authz.assert (the real pure can() on a fake principal).
//
// Every report is checked for what the caller's entity holds and for what it must never hold: a populated sibling
// legal entity of the same tenant, and a populated second tenant, each with its own clearly different amount, so a
// missing tenant or entity predicate shows as a foreign row rather than an empty page.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/reports/procurement-reports.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type ProcurementReportExportQuery,
  type ProcurementReportQuery,
  ProcurementReportExportQuerySchema,
  ProcurementReportQuerySchema,
  type RoleKey,
  type Scope,
  SupplyReportTableSchema,
} from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Queue } from 'bullmq';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import {
  EMERGENCY_REVIEW_DOCUMENT_TYPE,
  EMERGENCY_REVIEW_WORKFLOW_SPEC,
  EmergencyReviewSubject,
} from '../receipts/emergency-review';
import { ReceiptsService } from '../receipts/receipts.service';
import { quotationLineAmounts } from '../sourcing/sourcing.rules';
import { remainingValue } from '../orders/purchase-order.rules';
import { PurchaseOrdersService } from '../orders/purchase-orders.service';
import { PurchaseOrderRenderNudge } from '../orders/render/purchase-order-render.nudge';
import { PROCUREMENT_REPORT_ENTRIES } from './procurement-report.entries';
import { reportMeta } from './procurement-report.rules';
import { ProcurementReportsController } from './procurement-reports.controller';
import { ProcurementReportsModule } from './procurement-reports.module';
import { ProcurementReportsService } from './procurement-reports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
/** A second legal entity of tenant A: it holds its own populated order and no row of entity A's. */
let scopeB: TxScope;
/** A second tenant: it holds its own populated order and no row of tenant A's. */
let scopeC: TxScope;
/** Two more legal entities of tenant A, each holding one synthetic export-boundary fixture of its own. */
let scopeD: TxScope;
let scopeE: TxScope;
let idpA = '';
let idpC = '';
let deptA = '';
let deptB = '';
let deptC = '';
let deptD = '';
let deptE = '';
let projectA = '';
let projectB = '';
let approvals: ApprovalsService;
let audit: AuditService;
let service: PurchaseOrdersService;
let receiptsService: ReceiptsService;
let reports: ProcurementReportsService;
let catalogue: ReportsService;

const U = {
  req: '',
  other: '',
  proc: '',
  acct: '',
  fin: '',
  mgmt: '',
  founder: '',
  wh: '',
  b: '',
  bm: '',
  c: '',
  cm: '',
  d: '',
  dm: '',
  e: '',
  em: '',
};
const roles: Partial<Record<RoleKey, string[]>> = {};
const resetRoles = () => {
  roles.accountant = [U.acct];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: {
  userId: string;
  role: RoleKey;
  scope: TxScope | null;
  /** Replaces the role's default grants, as an admin's edit of the live grants would. */
  grants: Map<Permission, Scope> | null;
} = {
  userId: '',
  role: 'procurement',
  scope: null,
  grants: null,
};
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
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
  grants: current.grants ?? grantsOf(current.role),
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
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new HttpException({ code: 'forbidden', message: 'Forbidden' }, 403);
    }
  },
};
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

/** A page of a report, with the query contract's defaults, as the controller parses them. */
const table = (name: string, query: Partial<ProcurementReportQuery> = {}) =>
  reports.table(name, ProcurementReportQuerySchema.parse(query));
/** The whole report as CSV, with the export contract's parsing, as the controller parses it. */
const csv = (name: string, query: Partial<ProcurementReportExportQuery> = {}) =>
  reports.csv(name, ProcurementReportExportQuerySchema.parse(query));

// ---------------------------------------------------------------------------------------- fixture holders

let poSeq = 0;
let panSeq = 0;
let foreignSeq = 0;
/** The next purchase_orders number_seq range a cap fixture may use; each call takes its own disjoint block. */
let capSeqBase = 500_000;
/** Rows per bulk statement of a cap fixture: small enough that every insert stays under the statement timeout. */
const CAP_BATCH = 1_000;
const fixture = {
  V1: '',
  V2: '',
  V3: '',
  VB: '',
  VC: '',
  VD: '',
  VE: '',
  PO1: { id: '', prId: '', lineId: '' },
  PO2: { id: '', prId: '', lineId: '' },
  PO3: { id: '', prId: '', lineId: '' },
  PO4: { id: '', prId: '', lineId: '' },
  PO5: { id: '', prId: '', lineId: '' },
};
const amounts = {
  /** Entity B's one issued order, clearly different from every entity A amount. */
  sibling: '4321.00',
  siblingNumber: 'PO-B-1',
  /** Tenant C's one issued order. */
  foreign: '9876.00',
  foreignNumber: 'PO-C-1',
};
const taxCodeCache = new Map<string, string>();

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  const otherEntityId = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeB = { tenantId: scopeA.tenantId, organizationId: otherEntityId };
  const second = await createTenantWithEntity(appPool);
  scopeC = { tenantId: second.tenantId, organizationId: second.organizationId };
  idpC = second.idpOrgId;
  scopeD = { tenantId: scopeA.tenantId, organizationId: await insertEntity() };
  scopeE = { tenantId: scopeA.tenantId, organizationId: await insertEntity() };

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA, roleKeys: [roleKey] })).userId;
  U.req = await staff('operations_officer');
  U.other = await staff('operations_officer');
  U.proc = await staff('procurement');
  U.acct = await staff('accountant');
  U.fin = await staff('finance');
  U.mgmt = await staff('management');
  U.founder = await staff('founder');
  U.wh = await staff('warehouse');
  U.b = (
    await createStaffUser(appPool, { ...scopeB, idpOrgId: idpA, roleKeys: ['procurement'] })
  ).userId;
  U.bm = (
    await createStaffUser(appPool, { ...scopeB, idpOrgId: idpA, roleKeys: ['management'] })
  ).userId;
  U.c = (
    await createStaffUser(appPool, { ...scopeC, idpOrgId: idpC, roleKeys: ['procurement'] })
  ).userId;
  U.cm = (
    await createStaffUser(appPool, { ...scopeC, idpOrgId: idpC, roleKeys: ['management'] })
  ).userId;
  U.d = (
    await createStaffUser(appPool, { ...scopeD, idpOrgId: idpA, roleKeys: ['procurement'] })
  ).userId;
  U.dm = (
    await createStaffUser(appPool, { ...scopeD, idpOrgId: idpA, roleKeys: ['management'] })
  ).userId;
  U.e = (
    await createStaffUser(appPool, { ...scopeE, idpOrgId: idpA, roleKeys: ['procurement'] })
  ).userId;
  U.em = (
    await createStaffUser(appPool, { ...scopeE, idpOrgId: idpA, roleKeys: ['management'] })
  ).userId;
  resetRoles();
  deptA = (await createDepartment(appPool, scopeA)).departmentId;
  deptB = (await createDepartment(appPool, scopeB)).departmentId;
  deptC = (await createDepartment(appPool, scopeC)).departmentId;
  deptD = (await createDepartment(appPool, scopeD)).departmentId;
  deptE = (await createDepartment(appPool, scopeE)).departmentId;

  projectA = await insertProject(scopeA, U.proc);
  projectB = await insertProject(scopeB, U.b);

  // The workflows, published by a second person, as the seed does.
  audit = new AuditService(db);
  as(U.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: EMERGENCY_REVIEW_DOCUMENT_TYPE,
    name: 'Emergency purchase review',
    spec: EMERGENCY_REVIEW_WORKFLOW_SPEC,
  });
  await adminPublisher.publish(EMERGENCY_REVIEW_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  const renderNudge = new PurchaseOrderRenderNudge(renderQueue as unknown as Queue);
  approvals.registerSubject(new EmergencyReviewSubject(audit, approvals));
  service = new PurchaseOrdersService(
    db,
    approvals,
    audit,
    caller,
    () => now,
    undefined,
    renderNudge,
  );
  receiptsService = new ReceiptsService(
    db,
    authz as unknown as AuthzService,
    audit,
    new NumberingService(),
    caller,
    () => now,
    approvals,
  );
  reports = new ProcurementReportsService(db, caller);
  catalogue = new ReportsService(db, caller, audit);
  new ReportsModule(catalogue).onModuleInit();
  new ProcurementReportsModule(catalogue).onModuleInit();

  // The five report fixture orders of entity A, in NPR with VAT 13%.
  as(U.proc, 'procurement');
  fixture.V1 = await vendor(scopeA, U.proc, U.mgmt);
  fixture.V2 = await vendor(scopeA, U.proc, U.mgmt);
  fixture.V3 = await vendor(scopeA, U.proc, U.mgmt);
  // PO1: 1 x 1,000.00 against an estimate of 900.00; received in full on time.
  fixture.PO1 = await issued({
    vendorId: fixture.V1,
    quantity: '1',
    unitPrice: '1000.00',
    estimate: '900.00',
  });
  await receive(fixture.PO1, '1');
  // PO2: 2 x 500.00 at the estimate; one received, one still open (565.00), on the project.
  fixture.PO2 = await issued({
    vendorId: fixture.V1,
    quantity: '2',
    unitPrice: '500.00',
    estimate: '500.00',
  });
  await receive(fixture.PO2, '1');
  await exec(
    scopeA,
    sql`UPDATE app.purchase_requests SET project_id = ${projectA} WHERE id = ${fixture.PO2.prId}`,
  );
  // PO3: 1 x 2,000.00, required by 2026-11-01; received in full but late.
  fixture.PO3 = await issued({
    vendorId: fixture.V2,
    quantity: '1',
    unitPrice: '2000.00',
    requiredBy: '2026-11-01',
  });
  await receive(fixture.PO3, '1');
  // PO4: 1 x 100.00, never received (113.00 open).
  fixture.PO4 = await issued({ vendorId: fixture.V2, quantity: '1', unitPrice: '100.00' });
  // PO5: an emergency order received in full, so its review waits as pending.
  fixture.PO5 = await issued({ vendorId: fixture.V3, emergency: true });
  await receive(fixture.PO5, '1');

  // A populated sibling entity and a populated second tenant, each with its own amount and its own vendor.
  fixture.VB = await vendor(scopeB, U.b, U.bm);
  await seedIssuedOrder(scopeB, {
    amount: amounts.sibling,
    number: amounts.siblingNumber,
    vendorId: fixture.VB,
    projectId: projectB,
    requester: U.b,
    createdBy: U.b,
    departmentId: deptB,
  });
  fixture.VC = await vendor(scopeC, U.c, U.cm);
  await seedIssuedOrder(scopeC, {
    amount: amounts.foreign,
    number: amounts.foreignNumber,
    vendorId: fixture.VC,
    projectId: null,
    requester: U.c,
    createdBy: U.c,
    departmentId: deptC,
  });
  fixture.VD = await vendor(scopeD, U.d, U.dm);
  fixture.VE = await vendor(scopeE, U.e, U.em);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRoles();
  current.scope = null;
  current.grants = null;
  as(U.proc, 'procurement');
});

// ---------------------------------------------------------------------------------------- helpers

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const codeOf = (e: HttpException) => (e.getResponse() as { code?: string }).code;
const statusOf = (e: HttpException) => e.getStatus();

/** A project of one entity, the shape the project fixture writes. */
async function insertProject(scope: TxScope, manager: string): Promise<string> {
  const id = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type,
          project_manager_user_id, manual_reason)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`PRJ-${id.slice(0, 8)}`},
                'Report fixture', 'manual', 'software', ${manager}, 'Fixture')`,
  );
  return id;
}

/** One more legal entity of tenant A. */
async function insertEntity(): Promise<string> {
  const id = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${id}, ${scopeA.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
  );
  return id;
}

/**
 * A synthetic export-boundary fixture in one entity: `count` issued orders of 1.00 each, each fully `cancelled`
 * (remaining 0.00) or fully open (remaining 1.00), seeded in batches of `CAP_BATCH` rows. Every zero-remaining
 * order cancels its line, so no receipt rows are written either.
 */
async function seedCapOrders(
  scope: TxScope,
  user: string,
  department: string,
  opts: { prefix: string; count: number; cancelled: boolean; vendorId: string },
): Promise<void> {
  const { costCenterId } = await createCostCenter(appPool, scope);
  const prId = randomUUID();
  // Its own number_seq block, so two fixtures in one entity never collide on (entity, fiscal year, seq). The whole
  // block is reserved up front, so successive calls take disjoint ranges whatever their sizes.
  const seqBase = capSeqBase;
  capSeqBase += opts.count + 1;
  const taxCodeId = await taxCodeOf(scope);
  await exec(
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, number, request_type,
          department_id, requester_user_id, cost_center_id, justification, required_by, budget_code,
          currency, status, fx_rate, estimated_total, estimated_total_npr)
        VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, ${`PR-${opts.prefix}`},
                'goods', ${department}, ${user}, ${costCenterId}, 'Cap fixture', '2026-12-01',
                'IT-2083', 'NPR', 'approved', 1, 0, 0)`,
  );
  for (let start = 1; start <= opts.count; start += CAP_BATCH) {
    const end = Math.min(start + CAP_BATCH - 1, opts.count);
    await exec(
      scope,
      sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
            purchase_request_id, vendor_id, currency, status, payment_terms_days, approved_total, fx_rate,
            approved_total_npr, approved_band, current_version, issued_at, issued_by, created_by)
          SELECT gen_random_uuid(), ${scope.tenantId}, ${scope.organizationId}, ${opts.prefix} || g,
                 ${seqBase}::int + g, '2082/83', ${prId}, ${opts.vendorId}, 'NPR', 'issued', 30, '1.00', 1, '1.00',
                 'base', 1, ${now.toISOString()}, ${user}, ${user}
            FROM generate_series(${start}::int, ${end}::int) g`,
    );
    // This batch's own scoped sequence bounds, so each line insert reads only the orders it just wrote.
    await exec(
      scope,
      sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
            purchase_request_id, line_no, kind, description, uom, ordered_quantity, cancelled_quantity,
            unit_price, tax_code_id, gross, tax_amount, line_total)
          SELECT gen_random_uuid(), po.tenant_id, po.organization_id, po.id, po.purchase_request_id, 1,
                 'goods', 'Cap fixture', 'pcs', 1, ${opts.cancelled ? '1.0000' : '0.0000'}, '1.00',
                 ${taxCodeId}, '1.00', '0.00', '1.00'
            FROM app.purchase_orders po
           WHERE po.tenant_id = ${scope.tenantId} AND po.organization_id = ${scope.organizationId}
             AND po.number_seq BETWEEN ${seqBase + start}::int AND ${seqBase + end}::int`,
    );
  }
}

/** A VAT 13% code of the tenant, once. */
async function taxCodeOf(scope: TxScope): Promise<string> {
  const cached = taxCodeCache.get(scope.tenantId);
  if (cached !== undefined) return cached;
  const { rows } = await exec(
    scope,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scope.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
  );
  const id = (rows[0] as { id: string }).id;
  taxCodeCache.set(scope.tenantId, id);
  return id;
}

type VendorStatus = 'approved' | 'draft' | 'pending_kyc' | 'suspended' | 'blocked';
/** A vendor in `status` with an active account in `scope`; `approvedBy` is a second person, as the CHECK requires. */
async function vendor(
  scope: TxScope,
  creator: string,
  approvedBy: string,
  status: VendorStatus = 'approved',
) {
  const { partyId } = await createParty(appPool, {
    tenantId: scope.tenantId,
    kind: 'vendor',
    organizationId: scope.organizationId,
  });
  const name = `Vendor ${partyId.slice(0, 6)}`;
  const pan = String(200_000_000 + (panSeq += 1));
  await exec(
    scope,
    sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
        WHERE tenant_id = ${scope.tenantId} AND id = ${partyId}`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${partyId}, ${scope.tenantId}, ${status}, ${creator},
                ${status === 'draft' || status === 'pending_kyc' ? null : approvedBy})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${partyId}, true)`,
  );
  return partyId;
}

/**
 * An approved request and its draft PO in `scope` (P2's shape: number taken, version 0) with one line of
 * `quantity` x `unitPrice` + 13% VAT, and the request line it prices (`estimate`, default the unit price).
 */
async function draftPo(
  opts: {
    vendorId?: string;
    scope?: TxScope;
    quantity?: string;
    unitPrice?: string;
    estimate?: string;
    requiredBy?: string;
    emergency?: boolean;
    /** Who raised the purchase request; the requester by default. */
    requester?: string;
  } = {},
): Promise<{ id: string; prId: string; lineId: string }> {
  const scope = opts.scope ?? scopeA;
  const vendorId = opts.vendorId ?? (await vendor(scope, U.proc, U.mgmt));
  const quantity = opts.quantity ?? '1';
  const unitPrice = opts.unitPrice ?? '79646.02';
  const estimate = opts.estimate ?? unitPrice;
  const a = quotationLineAmounts(quantity, unitPrice, 1300);
  const prId = randomUUID();
  const prLineId = randomUUID();
  const costCenterId = (await createCostCenter(appPool, scope)).costCenterId;
  await exec(
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, 'goods', ${departmentOf(scope)},
                ${opts.requester ?? U.req}, ${costCenterId},
                'Laptops', ${opts.requiredBy ?? '2026-12-01'}, 'IT-2083', 'NPR')`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.purchase_request_lines (id, tenant_id, organization_id, purchase_request_id, line_no,
          description, uom, quantity, estimated_unit_price, estimated_amount)
        VALUES (${prLineId}, ${scope.tenantId}, ${scope.organizationId}, ${prId}, 1, 'Laptop', 'pcs',
                ${quantity}, ${estimate},
                ${new Decimal(quantity).times(estimate).toDecimalPlaces(2).toFixed(2)})`,
  );
  await exec(
    scope,
    sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = ${a.lineTotal},
          estimated_total_npr = ${a.lineTotal}, number = ${`PR-T-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
  );
  if (opts.emergency === true) {
    await exec(
      scope,
      sql`UPDATE app.purchase_requests SET is_emergency = true, emergency_reason = 'The server room is flooding'
          WHERE id = ${prId}`,
    );
  }
  const id = randomUUID();
  poSeq += 1;
  await exec(
    scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`PO-T-${poSeq}`}, ${poSeq}, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 30, ${a.lineTotal}, 1, ${a.lineTotal}, 'base', ${U.proc})`,
  );
  const lineId = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
          purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price,
          tax_code_id, gross, tax_amount, line_total)
        VALUES (${lineId}, ${scope.tenantId}, ${scope.organizationId}, ${id}, ${prId}, 1, ${prLineId},
                'goods', 'Laptop', 'pcs', ${quantity}, ${unitPrice}, ${await taxCodeOf(scope)},
                ${a.gross}, ${a.taxAmount}, ${a.lineTotal})`,
  );
  return { id, prId, lineId };
}

async function issued(opts: Parameters<typeof draftPo>[0] = {}) {
  const po = await draftPo(opts);
  await service.issue(po.id, randomUUID());
  return po;
}

/** A goods receipt of `quantity` on the PO's line by the warehouse; confirmed unless `draft`. */
async function receive(
  po: { id: string; lineId: string },
  quantity: string,
  draft = false,
  receivedAt = '2026-11-09',
) {
  as(U.wh, 'warehouse');
  try {
    const r = await receiptsService.create(
      {
        purchaseOrderId: po.id,
        kind: 'goods',
        receivedAt,
        lines: [{ poLineId: po.lineId, quantity }],
      },
      randomUUID(),
    );
    if (!draft) await receiptsService.confirm(r.id, randomUUID());
  } finally {
    as(U.proc, 'procurement');
  }
}

/**
 * One issued order in `scope`, seeded straight into the tables (the fixture half that proves isolation: these rows
 * are never read through the order routes, only through the reports).
 */
async function seedIssuedOrder(
  scope: TxScope,
  opts: {
    amount: string;
    number: string;
    vendorId: string;
    projectId: string | null;
    requester: string;
    createdBy: string;
    departmentId: string;
  },
): Promise<{ poId: string; prId: string }> {
  const prId = randomUUID();
  const poId = randomUUID();
  const lineId = randomUUID();
  foreignSeq += 1;
  const costCenterId = (await createCostCenter(appPool, scope)).costCenterId;
  await exec(
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, number, request_type,
          department_id, requester_user_id, cost_center_id, justification, required_by, budget_code,
          currency, status, fx_rate, estimated_total, estimated_total_npr, project_id)
        VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, ${`PR-${opts.number}`}, 'goods',
                ${opts.departmentId}, ${opts.requester}, ${costCenterId}, 'Report fixture', '2026-12-01',
                'IT-2083', 'NPR', 'approved', 1, ${opts.amount}, ${opts.amount}, ${opts.projectId})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, status, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, current_version, issued_at, issued_by, created_by)
        VALUES (${poId}, ${scope.tenantId}, ${scope.organizationId}, ${opts.number}, ${foreignSeq},
                '2082/83', ${prId}, ${opts.vendorId}, 'NPR', 'issued', 30, ${opts.amount}, 1,
                ${opts.amount}, 'base', 1, ${now.toISOString()}, ${opts.createdBy}, ${opts.createdBy})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
          purchase_request_id, line_no, kind, description, uom, ordered_quantity, unit_price, tax_code_id,
          gross, tax_amount, line_total)
        VALUES (${lineId}, ${scope.tenantId}, ${scope.organizationId}, ${poId}, ${prId}, 1, 'goods',
                'Report fixture', 'pcs', 1, ${opts.amount}, ${await taxCodeOf(scope)}, ${opts.amount}, 0,
                ${opts.amount})`,
  );
  return { poId, prId };
}

/** The fixture POs are retired again after a query-count run, so later tests see the five-report fixture. */
async function retire(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx
      .update(purchaseOrders)
      .set({ status: 'cancelled', closedReason: 'Fixture cleanup after a query-count run' })
      .where(inArray(purchaseOrders.id, ids));
  });
}

const lineCount = (body: string) => body.split('\r\n').filter((line) => line !== '').length;

/** The department of a fixture scope (each entity has its own). */
function departmentOf(scope: TxScope): string {
  if (scope.organizationId === scopeA.organizationId) return deptA;
  if (scope.organizationId === scopeB.organizationId) return deptB;
  return deptC;
}

/** The render queue the nudge enqueues on (render on commit, S3); each test reads what was enqueued. */
const renderQueue = { add: vi.fn((..._args: unknown[]) => Promise.resolve({})) };

// ---------------------------------------------------------------------------------------- reports

describe('reports', () => {
  it('open commitments equal the sum of remaining values', async () => {
    const { table: t, total } = await table('open-commitments', {});
    expect(t.rows.map((row) => [row.number, row.remainingNpr])).toEqual([
      [poNumberOf(fixture.PO2.id), '565.00'],
      [poNumberOf(fixture.PO4.id), '113.00'],
    ]);
    expect(total).toBe(2);
    expect(t.totals).toEqual({
      orderedNpr: '1243.00',
      receivedNpr: '565.00',
      remainingNpr: '678.00',
    });

    // The same numbers, computed in the test from each order's own lines and confirmed receipts.
    const kept = [fixture.PO2.id, fixture.PO4.id];
    const lines = await read((tx) =>
      tx.select().from(purchaseOrderLines).where(inArray(purchaseOrderLines.purchaseOrderId, kept)),
    );
    const receivedRows = await read((tx) =>
      tx
        .select({ poLineId: receiptLines.poLineId, quantity: receiptLines.quantity })
        .from(receiptLines)
        .innerJoin(
          receipts,
          and(
            eq(receipts.tenantId, receiptLines.tenantId),
            eq(receipts.organizationId, receiptLines.organizationId),
            eq(receipts.id, receiptLines.receiptId),
          ),
        )
        .where(
          and(
            inArray(receiptLines.purchaseOrderId, kept),
            inArray(receipts.status, ['confirmed', 'reversed']),
          ),
        ),
    );
    const received = new Map<string, Decimal>();
    for (const row of receivedRows) {
      received.set(row.poLineId, (received.get(row.poLineId) ?? new Decimal(0)).plus(row.quantity));
    }
    const orderRows = await read((tx) =>
      tx.select().from(purchaseOrders).where(inArray(purchaseOrders.id, kept)),
    );
    let computed = new Decimal(0);
    for (const order of orderRows) {
      const v = remainingValue(
        order.currency,
        lines
          .filter((line) => line.purchaseOrderId === order.id)
          .map((line) => ({
            orderedQuantity: line.orderedQuantity,
            cancelledQuantity: line.cancelledQuantity,
            lineTotal: line.lineTotal,
            receivedQuantity: (received.get(line.id) ?? new Decimal(0)).toFixed(4),
          })),
      );
      expect(v.remainingValue).toBe(
        t.rows.find((row) => row.number === order.number)!.remainingNpr,
      );
      computed = computed.plus(new Decimal(v.remainingValue).times(order.fxRate));
    }
    expect(computed.toFixed(2)).toBe(t.totals!.remainingNpr);
  });

  it('drops a fully received order before paging, so it never takes a page slot', async () => {
    // PO1 is fully received and sorts first; it must not consume the first page slot of one row.
    const first = await table('open-commitments', { limit: 1, offset: 0 });
    expect(first.total).toBe(2);
    expect(first.table.rows.map((row) => row.number)).toEqual([poNumberOf(fixture.PO2.id)]);
    const second = await table('open-commitments', { limit: 1, offset: 1 });
    expect(second.table.rows.map((row) => row.number)).toEqual([poNumberOf(fixture.PO4.id)]);
    expect(second.table.totals).toEqual({
      orderedNpr: '1243.00',
      receivedNpr: '565.00',
      remainingNpr: '678.00',
    });
  });

  it('vendor performance per vendor', async () => {
    const { table: t } = await table('vendor-performance', {});
    const v1 = t.rows.find((row) => row.vendor === vendorName(fixture.V1))!;
    expect(v1).toMatchObject({
      orders: '2',
      measured: '1',
      onTime: '1',
      onTimePercent: '100.0',
      estimateNpr: '1900.00',
      orderedNpr: '2000.00',
      priceDifference: '5.3',
    });
    const v2 = t.rows.find((row) => row.vendor === vendorName(fixture.V2))!;
    expect(v2).toMatchObject({
      orders: '2',
      measured: '1',
      onTime: '0',
      onTimePercent: '0.0',
      estimateNpr: '2100.00',
      orderedNpr: '2100.00',
      priceDifference: '0.0',
    });
  });

  it('the six registers answer with their columns', async () => {
    for (const name of [
      'purchase-requests',
      'rfqs',
      'comparisons',
      'purchase-orders',
      'receipts',
      'bills',
    ] as const) {
      const { table: t } = await table(name, {});
      expect(t.columns).toEqual(reportMeta(name).columns);
      expect(SupplyReportTableSchema.parse(t).name).toBe(name);
    }

    const orders = await table('purchase-orders', {});
    expect(orders.table.rows).toHaveLength(5);
    expect(orders.total).toBe(5);
    expect(
      orders.table.rows.find((row) => row.number === poNumberOf(fixture.PO4.id)),
    ).toMatchObject({
      status: 'Issued',
      currency: 'NPR',
      orderedNpr: '113.00',
      receivedNpr: '0.00',
      remainingNpr: '113.00',
    });

    const goods = await table('receipts', {});
    expect(goods.table.rows).toHaveLength(4);
    expect(goods.table.rows.every((row) => typeof row.poHref === 'string')).toBe(true);
    expect(goods.table.rows.map((row) => row.quantity).sort()).toEqual(['1', '1', '1', '1']);
  });

  it('filters and paging', async () => {
    const byVendor = await table('purchase-orders', { vendorId: fixture.V1 });
    expect(byVendor.total).toBe(2);
    const byStatus = await table('purchase-orders', { status: ['issued'] });
    expect(byStatus.table.rows.map((row) => row.number)).toEqual([poNumberOf(fixture.PO4.id)]);
    const page = await table('purchase-orders', { limit: 2, offset: 2 });
    expect(page.total).toBe(5);
    expect(page.table.rows).toHaveLength(2);
    expect((await table('purchase-orders', { from: '2026-11-10' })).total).toBe(0);
    const refused = await httpErrorOf(
      table('purchase-orders', { from: '2026-11-10', to: '2026-11-09' }),
    );
    expect(statusOf(refused)).toBe(400);
    expect(codeOf(refused)).toBe('bad_request');

    // An RFQ's From and To read the day it was created (9 Nov), not its deadline (30 Nov).
    await exec(
      scopeA,
      sql`INSERT INTO app.rfqs (tenant_id, organization_id, purchase_request_id, number, deadline,
            created_by, created_at)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${fixture.PO4.prId}, 'RFQ-T-DATE',
                  '2026-11-30T04:00:00Z', ${U.proc}, '2026-11-09T04:00:00Z')`,
    );
    const byCreation = await table('rfqs', { from: '2026-11-09', to: '2026-11-09' });
    expect(byCreation.table.rows.map((row) => row.number)).toEqual(['RFQ-T-DATE']);
    expect((await table('rfqs', { from: '2026-11-30', to: '2026-11-30' })).total).toBe(0);
  });

  it('CSV holds every row', async () => {
    const { filename, body } = await csv('purchase-orders', {});
    expect(body.startsWith(`\uFEFF"Purchase order","Issued on"`)).toBe(true);
    expect(lineCount(body)).toBe(6);
    expect(filename).toBe('purchase-orders.csv');
    expect(body).toContain(poNumberOf(fixture.PO4.id));
    const unknown = await httpErrorOf(csv('stock', {}));
    expect(statusOf(unknown)).toBe(400);
    expect((unknown.getResponse() as { message?: string }).message).toBe('Unknown report');
  });

  it('an export reads every matching row', async () => {
    expect(lineCount((await csv('open-commitments', {})).body)).toBe(3);
    expect(lineCount((await csv('receipts', { vendorId: fixture.V1 })).body)).toBe(3);
    const refused = await httpErrorOf(
      csv('purchase-orders', { from: '2026-11-10', to: '2026-11-09' }),
    );
    expect(statusOf(refused)).toBe(400);
    expect(codeOf(refused)).toBe('bad_request');
  });
});

// ---------------------------------------------------------------------------------------- buying desk

describe('buying desk', () => {
  const deskPr = randomUUID();

  it('counts within the request scope', async () => {
    // A request waiting for sourcing, raised by U.req, and an RFQ that closes in two days.
    const { costCenterId } = await createCostCenter(appPool, scopeA);
    await exec(
      scopeA,
      sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
            requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
          VALUES (${deskPr}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'goods', ${deptA}, ${U.req},
                  ${costCenterId}, 'Desk fixture', '2026-12-01', 'IT-2083', 'NPR')`,
    );
    await exec(
      scopeA,
      sql`UPDATE app.purchase_requests SET status = 'dept_approved', number = 'PR-T-DESK', fx_rate = 1,
            estimated_total = 0, estimated_total_npr = 0 WHERE id = ${deskPr}`,
    );
    await exec(
      scopeA,
      sql`INSERT INTO app.rfqs (tenant_id, organization_id, purchase_request_id, number, deadline, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${deskPr}, 'RFQ-T-DESK',
                  ${new Date(now.getTime() + 2 * 86_400_000).toISOString()}, ${U.proc})`,
    );

    as(U.proc, 'procurement');
    expect(await reports.buyingDesk(now)).toEqual({
      prsAwaitingSourcing: 1,
      rfqsClosingSoon: 1,
      posAwaitingReceipt: 2,
      emergencyReviewsDue: 1,
    });

    // A second requester with own scope, who raised nothing, sees none of it.
    as(U.other, 'operations_officer');
    expect(await reports.buyingDesk(now)).toEqual({
      prsAwaitingSourcing: 0,
      rfqsClosingSoon: 0,
      posAwaitingReceipt: 0,
      emergencyReviewsDue: 0,
    });
  });

  it('grant required', () => {
    expect(Reflect.getMetadata(CAN_KEY, ProcurementReportsController.prototype.report)).toBe(
      'procurement.report.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, ProcurementReportsController.prototype.exportCsv)).toBe(
      'procurement.report.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, ProcurementReportsController.prototype.buyingDesk)).toBe(
      'procurement.pr.read',
    );
  });
});

// ---------------------------------------------------------------------------------------- isolation

describe('isolation', () => {
  it('reads only the caller entity, never a sibling entity or another tenant', async () => {
    as(U.proc, 'procurement');
    const mine = await table('open-commitments', {});
    expect(mine.table.rows.map((row) => row.number)).toEqual([
      poNumberOf(fixture.PO2.id),
      poNumberOf(fixture.PO4.id),
    ]);
    expect(mine.table.rows.map((row) => row.remainingNpr)).toEqual(['565.00', '113.00']);
    expect(mine.table.totals!.remainingNpr).toBe('678.00');

    // The sibling entity: its own positive control, and none of entity A's rows.
    as(U.b, 'procurement');
    current.scope = scopeB;
    const sibling = await table('open-commitments', {});
    expect(sibling.table.rows.map((row) => row.number)).toEqual([amounts.siblingNumber]);
    expect(sibling.table.rows.map((row) => row.remainingNpr)).toEqual([amounts.sibling]);
    expect(sibling.table.totals!.remainingNpr).toBe(amounts.sibling);

    // A second tenant: its own positive control, and neither entity A's nor entity B's rows.
    as(U.c, 'procurement');
    current.scope = scopeC;
    const foreign = await table('open-commitments', {});
    expect(foreign.table.rows.map((row) => row.number)).toEqual([amounts.foreignNumber]);
    expect(foreign.table.rows.map((row) => row.remainingNpr)).toEqual([amounts.foreign]);
    expect(foreign.table.totals!.remainingNpr).toBe(amounts.foreign);

    // A vendor and a project of another scope are filters that reach nothing at home.
    as(U.proc, 'procurement');
    current.scope = scopeA;
    expect((await table('purchase-orders', { vendorId: fixture.VC })).total).toBe(0);
    expect((await table('purchase-orders', { vendorId: fixture.VB })).total).toBe(0);
    expect((await table('purchase-orders', { projectId: projectB })).total).toBe(0);
    expect((await table('purchase-orders', { projectId: projectA })).total).toBe(1);

    as(U.b, 'procurement');
    current.scope = scopeB;
    expect((await table('purchase-orders', { vendorId: fixture.VB })).total).toBe(1);
    expect((await table('purchase-orders', { vendorId: fixture.V1 })).total).toBe(0);
    expect((await table('purchase-orders', { vendorId: fixture.VC })).total).toBe(0);
    expect((await table('purchase-orders', { projectId: projectB })).total).toBe(1);
    expect((await table('purchase-orders', { projectId: projectA })).total).toBe(0);

    as(U.c, 'procurement');
    current.scope = scopeC;
    expect((await table('purchase-orders', { vendorId: fixture.VC })).total).toBe(1);
    expect((await table('purchase-orders', { vendorId: fixture.VB })).total).toBe(0);
  });

  it('exports only the caller entity, never a sibling entity or another tenant', async () => {
    as(U.proc, 'procurement');
    const mine = (await csv('open-commitments', {})).body;
    expect(mine).toContain(poNumberOf(fixture.PO2.id));
    expect(mine).toContain(poNumberOf(fixture.PO4.id));
    expect(mine).not.toContain(amounts.siblingNumber);
    expect(mine).not.toContain(amounts.foreignNumber);
    expect(mine).not.toContain(amounts.sibling);
    expect(mine).not.toContain(amounts.foreign);

    current.scope = scopeB;
    as(U.b, 'procurement');
    const sibling = (await csv('open-commitments', {})).body;
    expect(lineCount(sibling)).toBe(2);
    expect(sibling).toContain(amounts.siblingNumber);
    expect(sibling).not.toContain(poNumberOf(fixture.PO2.id));
    expect(sibling).not.toContain(amounts.foreignNumber);

    current.scope = scopeC;
    as(U.c, 'procurement');
    const foreign = (await csv('open-commitments', {})).body;
    expect(lineCount(foreign)).toBe(2);
    expect(foreign).toContain(amounts.foreignNumber);
    expect(foreign).not.toContain(amounts.siblingNumber);
    expect(foreign).not.toContain(poNumberOf(fixture.PO2.id));
  });

  it('filters a foreign vendor or project to a header, and the caller own filter to its row', async () => {
    as(U.proc, 'procurement');
    current.scope = scopeA;
    expect(lineCount((await csv('open-commitments', { vendorId: fixture.VC })).body)).toBe(1);
    expect(lineCount((await csv('open-commitments', { projectId: projectB })).body)).toBe(1);
    const ownVendor = (await csv('open-commitments', { vendorId: fixture.V1 })).body;
    expect(lineCount(ownVendor)).toBe(2);
    expect(ownVendor).toContain('565.00');
    expect(lineCount((await csv('purchase-orders', { projectId: projectA })).body)).toBe(2);

    as(U.b, 'procurement');
    current.scope = scopeB;
    expect(lineCount((await csv('open-commitments', { vendorId: fixture.VB })).body)).toBe(2);
    expect(lineCount((await csv('open-commitments', { vendorId: fixture.VC })).body)).toBe(1);
    expect(lineCount((await csv('purchase-orders', { projectId: projectB })).body)).toBe(2);
    expect(lineCount((await csv('purchase-orders', { projectId: projectA })).body)).toBe(1);

    as(U.c, 'procurement');
    current.scope = scopeC;
    expect(lineCount((await csv('open-commitments', { vendorId: fixture.VC })).body)).toBe(2);
    expect(lineCount((await csv('open-commitments', { vendorId: fixture.VB })).body)).toBe(1);
  });

  it('lists the project its request carries, in day then display-number order', async () => {
    as(U.proc, 'procurement');
    // Two requests of the same Kathmandu day whose times and numbers run opposite ways: PR-Z is earlier (09:00)
    // and the larger display number, PR-A is later (10:00) and the smaller. The order is the number's, descending.
    const projectRequest = async (number: string, createdAt: string, amount: string) => {
      const { costCenterId } = await createCostCenter(appPool, scopeA);
      await exec(
        scopeA,
        sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, number, request_type,
              department_id, requester_user_id, cost_center_id, justification, required_by, budget_code,
              currency, status, fx_rate, estimated_total, estimated_total_npr, project_id, created_at)
            VALUES (${randomUUID()}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${number}, 'goods',
                    ${deptA}, ${U.req}, ${costCenterId}, 'Project fixture', '2026-12-01', 'IT-2083',
                    'NPR', 'approved', 1, ${amount}, ${amount}, ${projectA}, ${createdAt})`,
      );
    };
    await projectRequest('PR-Z', '2026-11-05T09:00:00Z', '10.00');
    await projectRequest('PR-A', '2026-11-05T10:00:00Z', '20.00');

    const full = await table('project-purchases', {});
    expect(full.total).toBe(4);
    const listed = full.table.rows.map((row) => [row.number, row.kind, row.amountNpr]);
    // The project's own request and order (9 Nov), then the same-day pair by display number, not by time.
    expect(listed.map((row) => row[1])).toEqual([
      'Purchase request',
      'Purchase order',
      'Purchase request',
      'Purchase request',
    ]);
    expect(listed.slice(1, 4)).toEqual([
      [poNumberOf(fixture.PO2.id), 'Purchase order', '1130.00'],
      ['PR-Z', 'Purchase request', '10.00'],
      ['PR-A', 'Purchase request', '20.00'],
    ]);

    // One row a page, through the whole report: the consecutive pages are the full order, with no duplicate.
    const paged: (string | null | undefined)[] = [];
    for (let offset = 0; offset < full.total; offset += 1) {
      const page = await table('project-purchases', { limit: 1, offset });
      expect(page.total).toBe(full.total);
      expect(page.table.rows).toHaveLength(1);
      paged.push(page.table.rows[0]!.number);
    }
    expect(paged).toEqual(listed.map((row) => row[0]));
    expect(new Set(paged).size).toBe(full.total);

    current.scope = scopeB;
    as(U.b, 'procurement');
    const sibling = await table('project-purchases', {});
    expect(sibling.table.rows.map((row) => row.amountNpr)).toEqual([
      amounts.sibling,
      amounts.sibling,
    ]);
    current.scope = scopeC;
    as(U.c, 'procurement');
    expect((await table('project-purchases', {})).total).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------- export boundary

describe('export boundary', () => {
  it('refuses an export above 10,000 positive commitments instead of truncating it', async () => {
    as(U.d, 'procurement');
    current.scope = scopeD;
    await seedCapOrders(scopeD, U.d, deptD, {
      prefix: 'PO-D-',
      count: 10_002,
      cancelled: false,
      vendorId: fixture.VD,
    });

    // The total is the exact kept count, not a 10,001-row candidate window: one more than the export cap.
    const page = await table('open-commitments', { limit: 1, offset: 0 });
    expect(page.total).toBe(10_002);
    expect(page.table.rows).toHaveLength(1);

    const refused = await httpErrorOf(csv('open-commitments', {}));
    expect(statusOf(refused)).toBe(400);
    expect(codeOf(refused)).toBe('bad_request');
    expect((refused.getResponse() as { message?: string }).message).toBe(
      'This export has more than 10,000 rows. Narrow the dates or filters and try again.',
    );
  });

  it('keeps a positive order that sorts after more than 10,000 zero-remaining ones', async () => {
    as(U.e, 'procurement');
    current.scope = scopeE;
    await seedCapOrders(scopeE, U.e, deptE, {
      prefix: 'PO-0000-',
      count: 10_002,
      cancelled: true,
      vendorId: fixture.VE,
    });
    await seedCapOrders(scopeE, U.e, deptE, {
      prefix: 'PO-Z-',
      count: 1,
      cancelled: false,
      vendorId: fixture.VE,
    });

    // A candidate window taken before the remaining-value rule would keep only the 10,002 closed ones.
    const exported = await csv('open-commitments', {});
    expect(lineCount(exported.body)).toBe(2);
    expect(exported.body).toContain('PO-Z-1');
    const page = await table('open-commitments', {});
    expect(page.total).toBe(1);
    expect(page.table.rows.map((row) => row.number)).toEqual(['PO-Z-1']);
    expect(page.table.rows[0]!.remainingNpr).toBe('1.00');
  });
});

// ---------------------------------------------------------------------------------------- query count

describe('query count', () => {
  const statements: string[] = [];
  let counting: ProcurementReportsService;

  beforeAll(() => {
    const countingDb = drizzle({
      client: appPool,
      logger: {
        logQuery: (query: string, _params: unknown[]) => {
          statements.push(query);
        },
      },
    });
    counting = new ProcurementReportsService(countingDb, caller);
  });

  const growing = async (): Promise<{ id: string; prId: string; lineId: string }[]> => {
    const extra: { id: string; prId: string; lineId: string }[] = [];
    for (let i = 0; i < 5; i += 1) {
      extra.push(await issued({ vendorId: fixture.V1, quantity: '1', unitPrice: '10.00' }));
    }
    return extra;
  };

  it('purchase orders do not grow with rows', async () => {
    as(U.proc, 'procurement');
    statements.length = 0;
    await counting.table('purchase-orders', ProcurementReportQuerySchema.parse({}));
    const n5 = statements.length;
    const extra = await growing();
    try {
      statements.length = 0;
      await counting.table('purchase-orders', ProcurementReportQuerySchema.parse({}));
      const n10 = statements.length;
      expect(n10).toBe(n5);
      // measured 7 on 2026-12-12: begin, the settings statement, count, rows, lines, receipts, commit
      expect(n5).toBeLessThanOrEqual(7);
    } finally {
      await retire(extra.map((po) => po.id));
    }
  });

  it('open commitments do not grow with rows', async () => {
    as(U.proc, 'procurement');
    statements.length = 0;
    await counting.table('open-commitments', ProcurementReportQuerySchema.parse({}));
    const n5 = statements.length;
    const extra = await growing();
    try {
      statements.length = 0;
      await counting.table('open-commitments', ProcurementReportQuerySchema.parse({}));
      const n10 = statements.length;
      expect(n10).toBe(n5);
      // measured 6 on 2026-12-12: begin, the settings statement, the candidates, the lines, receipts, commit
      expect(n5).toBeLessThanOrEqual(6);
    } finally {
      await retire(extra.map((po) => po.id));
    }
  });
});

// ---------------------------------------------------------------------------------------- catalogue

describe('catalogue', () => {
  it('lists the purchasing reports', async () => {
    as(U.proc, 'procurement');
    const items = catalogue.list().filter((item) => item.group === 'purchasing');
    expect(items).toHaveLength(9);
    expect(items.every((item) => item.groupHeading === 'Purchasing')).toBe(true);
    expect(items.map((item) => item.key).sort()).toEqual(
      [
        'goods_receipts',
        'open_commitments',
        'purchase_orders',
        'purchase_requests',
        'rfqs',
        'rfq_comparisons',
        'vendor_bills',
        'vendor_performance',
        'project_purchases',
      ].sort(),
    );

    // The nine keys never take a key another group already registers.
    const otherGroups = [
      'approval_aging',
      'quotations_expiring',
      'invoiced_revenue',
      'collections',
      'project_status',
      'approval_tile',
    ];
    expect(
      PROCUREMENT_REPORT_ENTRIES.map((entry) => entry.key).filter((key) =>
        otherGroups.includes(key),
      ),
    ).toEqual([]);

    // A requester without procurement.report.read opens none of them.
    as(U.other, 'operations_officer');
    expect(catalogue.list().filter((item) => item.group === 'purchasing')).toEqual([]);

    as(U.proc, 'procurement');
    const result = await catalogue.get('open_commitments', {});
    expect(result.rowCount).toBe(2);
    expect(result.series).toEqual([]);
    expect(result.rows.map((row) => row.remainingNpr)).toEqual(['565.00', '113.00']);
  });
});

// ---------------------------------------------------------------------------------------- helpers that read the fixture

function poNumberOf(id: string): string {
  const numbers: Record<string, string> = {
    [fixture.PO1.id]: 'PO-T-1',
    [fixture.PO2.id]: 'PO-T-2',
    [fixture.PO3.id]: 'PO-T-3',
    [fixture.PO4.id]: 'PO-T-4',
    [fixture.PO5.id]: 'PO-T-5',
  };
  return numbers[id]!;
}

function vendorName(id: string): string {
  return `Vendor ${id.slice(0, 6)}`;
}
