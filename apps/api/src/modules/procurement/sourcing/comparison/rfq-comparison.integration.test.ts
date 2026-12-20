// Integration tests of the RFQ line comparison (unit S05) on a real Postgres (Testcontainers, needs Docker).
// Real: migrations as bos_owner, queries as bos_app, RfqComparisonService, and SourcingService with the real
// ApprovalsService, PrCommitmentSubject, NumberingService, MoneyService (NPR) and AuditService to make the RFQs,
// quotations and scores it reads. Faked: notify, the role directory, settings (min_quotes 3), the request context.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/sourcing/comparison/rfq-comparison.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  RfqComparisonViewSchema,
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
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { MoneyService } from '../../../../platform/settings/money.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import { ApprovalsService } from '../../../approvals/requests.service';
import { evidenceFixture, type EvidenceFixture } from '../../../evidence/evidence.fixture';
import { PrCommitmentSubject } from '../pr-commitment.subject';
import { PR_COMMITMENT_DOCUMENT_TYPE, PR_COMMITMENT_WORKFLOW_SPEC } from '../sourcing.rules';
import { SourcingService } from '../sourcing.service';
import { RfqComparisonService } from './rfq-comparison.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let approvals: ApprovalsService;
let service: SourcingService;
let comparisons: RfqComparisonService;
let deptA = '';
let deptB = '';
let vatCode = '';
/** Quotation files uploaded through the RFQ's evidence route, DocumentsService and the `evidence` owner policy. */
let evidence: EvidenceFixture;

const U = { req: '', proc: '', proc2: '', acct: '', fin: '', mgmt: '', mgmt2: '', founder: '' };
const roles: Partial<Record<RoleKey, string[]>> = {};
const resetRoles = () => {
  roles.accountant = [U.acct];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { userId: string; role: RoleKey; scope: TxScope | null } = {
  userId: '',
  role: 'procurement',
  scope: null,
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
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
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

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin0 = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin0.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeB = { tenantId: scopeA.tenantId, organizationId: otherEntityId };

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.req = await staff('operations_officer');
  U.proc = await staff('procurement');
  U.proc2 = await staff('procurement');
  U.acct = await staff('accountant');
  U.fin = await staff('finance');
  U.mgmt = await staff('management');
  U.mgmt2 = await staff('management');
  U.founder = await staff('founder');
  resetRoles();
  deptA = (await createDepartment(appPool, scopeA)).departmentId;
  deptB = (await createDepartment(appPool, scopeB)).departmentId;

  const { rows } = await exec(
    scopeA,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
  );
  vatCode = (rows[0] as { id: string }).id;

  const audit = new AuditService(db);
  as(U.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: PR_COMMITMENT_DOCUMENT_TYPE,
    name: 'Purchase commitment',
    spec: PR_COMMITMENT_WORKFLOW_SPEC,
  });
  await adminPublisher.publish(PR_COMMITMENT_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  const numbering = new NumberingService();
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  approvals.registerSubject(new PrCommitmentSubject(numbering, () => now));
  service = new SourcingService(
    db,
    approvals,
    audit,
    numbering,
    new MoneyService(db, {} as never),
    { get: () => Promise.resolve(3) } as never,
    caller,
    () => now,
  );
  evidence = await evidenceFixture(db, caller.current);
  comparisons = new RfqComparisonService(db, caller);
});

afterAll(async () => {
  await evidence?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRoles();
  current.scope = null;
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

let panSeq = 0;
/** A vendor in `status`, with an account in each of `accountIn`. */
async function vendor(
  status: 'approved' | 'draft',
  accountIn: TxScope[] = [scopeA],
): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  const name = `Vendor ${partyId.slice(0, 6)}`;
  const pan = String(100_000_000 + (panSeq += 1));
  await exec(
    scopeA,
    sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
        WHERE tenant_id = ${scopeA.tenantId} AND id = ${partyId}`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${partyId}, ${scopeA.tenantId}, ${status}, ${U.proc},
                ${status === 'approved' ? U.mgmt : null})`,
  );
  for (const s of accountIn) {
    await exec(
      s,
      sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id)
          VALUES (${s.tenantId}, ${s.organizationId}, ${partyId})`,
    );
  }
  return partyId;
}

/** A dept_approved request of `requester` in `scope`, with one line; returns its id and line id. */
async function deptApprovedPr(
  opts: { requester?: string; scope?: TxScope; emergency?: boolean } = {},
): Promise<{ id: string; lineId: string }> {
  const scope = opts.scope ?? scopeA;
  const id = randomUUID();
  const lineId = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency, is_emergency,
          emergency_reason)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, 'goods',
                ${scope === scopeA ? deptA : deptB}, ${opts.requester ?? U.req}, ${(await createCostCenter(appPool, scope)).costCenterId}, 'Laptops',
                '2026-12-01', 'IT-2083', 'NPR', ${opts.emergency ?? false},
                ${opts.emergency ? 'Server room flood' : null})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.purchase_request_lines (id, tenant_id, organization_id, purchase_request_id, line_no,
          description, uom, quantity, estimated_unit_price, estimated_amount)
        VALUES (${lineId}, ${scope.tenantId}, ${scope.organizationId}, ${id}, 1, 'Laptop', 'pcs', 1, 100000, 100000)`,
  );
  await exec(
    scope,
    sql`UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 100000,
          estimated_total_npr = 100000, number = ${`PR-T-${id.slice(0, 8)}`} WHERE id = ${id}`,
  );
  return { id, lineId };
}

/** The vendor's quotation file, uploaded in place on the RFQ by the caller (as the RFQ quote form does). */
const quoteFile = (rfqId: string) => evidence.upload('rfq', rfqId);

/** An RFQ with `n` approved vendors that each quote; quotation i has net `nets[i]` + 13% VAT. */
async function rfqWithQuotes(
  nets: string[],
  pr?: { id: string; lineId: string },
): Promise<{ rfqId: string; prId: string; quoteIds: string[] }> {
  const p = pr ?? (await deptApprovedPr());
  const vendorIds: string[] = [];
  for (const _ of nets) vendorIds.push(await vendor('approved'));
  const rfq = await service.createRfq(
    { purchaseRequestId: p.id, deadline: '2026-11-20T10:00:00+05:45', vendorIds },
    randomUUID(),
  );
  const quoteIds: string[] = [];
  for (const [i, net] of nets.entries()) {
    const q = await service.recordQuotation(
      rfq.id,
      {
        vendorId: vendorIds[i]!,
        documentId: await quoteFile(rfq.id),
        currency: 'NPR',
        lines: [{ prLineId: p.lineId, quantity: '1', unitPrice: net, taxCodeId: vatCode }],
      },
      randomUUID(),
    );
    quoteIds.push(q.id);
  }
  return { rfqId: rfq.id, prId: p.id, quoteIds };
}

/** Recommends quotation `pick` (by U.proc) and submits the commitment (by `submitter`). */
async function committed(nets: string[], pick = 0, pr?: { id: string; lineId: string }) {
  const r = await rfqWithQuotes(nets, pr);
  await service.recommend(
    r.rfqId,
    {
      vendorQuotationId: r.quoteIds[pick]!,
      rationale: 'Cheapest compliant quote',
      ...(nets.length < 3 ? { fewerThanThreeReason: 'Only these vendors stock it' } : {}),
    },
    randomUUID(),
  );
  return { ...r, commit: () => service.submitCommitment(r.rfqId, randomUUID()) };
}

const score = (rfqId: string, quotationId: string) =>
  service.scoreQuotation(
    rfqId,
    quotationId,
    {
      scores: [
        { criterion: 'quality', score: 4 },
        { criterion: 'price', score: 5 },
      ],
    },
    randomUUID(),
  );

// ---------------------------------------------------------------------------------------- comparison

describe('line comparison of an RFQ', () => {
  it('compares the request line across the quotations, cheapest first', async () => {
    const r = await rfqWithQuotes(['120000', '90000']);
    const view = RfqComparisonViewSchema.parse(await comparisons.view(r.rfqId));
    expect(view.vendors.map((v) => v.quotationId)).toEqual([r.quoteIds[1], r.quoteIds[0]]);
    expect(view.lines).toHaveLength(1);
    const [line] = view.lines;
    expect(line?.estimatedAmountNpr).toBe('100000.00');
    const [cheap, dear] = line?.cells ?? [];
    expect(cheap).toMatchObject({
      quotationId: r.quoteIds[1],
      lineTotalNpr: '90000.00',
      isLowest: true,
      diffFromEstimatePct: '-10.00',
    });
    expect(dear).toMatchObject({
      quotationId: r.quoteIds[0],
      lineTotalNpr: '120000.00',
      isLowest: false,
      diffFromLowestPct: '33.33',
    });
  });

  it('shows warranty, tax and terms of each quotation', async () => {
    const r = await rfqWithQuotes(['100000']);
    const id = r.quoteIds[0]!;
    await exec(
      scopeA,
      sql`UPDATE app.vendor_quotations SET warranty = '2 years', terms = '50% advance' WHERE id = ${id}`,
    );
    const [vendor] = (await comparisons.view(r.rfqId)).vendors;
    expect(vendor).toMatchObject({
      quotationId: id,
      warranty: '2 years',
      terms: '50% advance',
      taxNpr: '13000.00',
      totalNpr: '113000.00',
    });
  });

  it('shows the mean score to procurement', async () => {
    const r = await rfqWithQuotes(['100000']);
    as(U.proc, 'procurement');
    await score(r.rfqId, r.quoteIds[0]!);
    const [vendor] = (await comparisons.view(r.rfqId)).vendors;
    expect(vendor?.score).toBe('4.50');
  });

  it('leaves scores out for a reader without procurement.sourcing', async () => {
    const r = await rfqWithQuotes(['100000', '90000']);
    await score(r.rfqId, r.quoteIds[0]!);
    as(U.acct, 'accountant');
    const view = RfqComparisonViewSchema.parse(await comparisons.view(r.rfqId));
    expect(view.vendors).toHaveLength(2);
    for (const v of view.vendors) expect('score' in v).toBe(false);
  });

  it('marks the recommended quotation', async () => {
    const c = await committed(['100000', '90000'], 1);
    const { vendors } = await comparisons.view(c.rfqId);
    expect(vendors.find((v) => v.quotationId === c.quoteIds[1])?.isRecommended).toBe(true);
    expect(vendors.find((v) => v.quotationId === c.quoteIds[0])?.isRecommended).toBe(false);
  });

  it('a superseded revision is left out of the comparison', async () => {
    const pr = await deptApprovedPr();
    const r = await rfqWithQuotes(['120000', '90000'], pr);
    const { rows } = await exec(
      scopeA,
      sql`SELECT vendor_id FROM app.vendor_quotations WHERE id = ${r.quoteIds[0]}`,
    );
    const created = await service.reviseQuotation(
      r.rfqId,
      r.quoteIds[0]!,
      {
        vendorId: (rows[0] as { vendor_id: string }).vendor_id,
        documentId: await quoteFile(r.rfqId),
        currency: 'NPR',
        lines: [{ prLineId: pr.lineId, quantity: '1', unitPrice: '80000', taxCodeId: vatCode }],
      },
      randomUUID(),
    );
    const { vendors } = await comparisons.view(r.rfqId);
    expect(vendors).toHaveLength(2);
    expect(vendors.find((v) => v.quotationId === created.id)?.revisionNo).toBe(2);
    expect(vendors.map((v) => v.quotationId)).not.toContain(r.quoteIds[0]);
  });

  it("another entity's RFQ is not found", async () => {
    const r = await rfqWithQuotes(['100000']);
    current.scope = scopeB;
    const e = await httpErrorOf(comparisons.view(r.rfqId));
    expect(e.getStatus()).toBe(404);
    expect(codeOf(e)).toBe('not_found');
  });
});
