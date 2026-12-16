// Integration test of expense claims (P7 unit H14, tests W4 to W12) on a real Postgres with RLS. Real: migrations,
// bos_app queries inside withTx, EmployeesService, MoneyService (with SettingsService), NumberingService,
// DocumentsService (its owner listing; storage, links, queue and audit are never reached), ExpensePolicyService.
// Faked: the caller (a principal built by hand, as the request store would bind it).
// Tests run in order: W8 adds a newer USD rate, which the earlier W5 and W6 must not see.
// Run: pnpm --filter @bos/api exec vitest run src/modules/expenses/expense-claims.integration.test.ts
import 'reflect-metadata';
import './expenses.reach';

import { randomUUID } from 'node:crypto';

import {
  ExpenseClaimDtoSchema,
  type ExpenseClaimLineInput,
  type Permission,
  type Scope,
} from '@bos/contracts';
import {
  createCostCenter,
  createStaffUser,
  createTenantWithEntity,
  expenseClaimReceipts,
  scoped,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';
import { ExpenseClaimsService } from './expense-claims.service';
import { ExpenseConfigService } from './expense-config.service';
import { ExpensePolicyService } from './expense-policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-12-07T06:00:00Z');
const OWN: [Permission, Scope][] = [
  ['expense.claim', 'own'],
  ['expense.read', 'own'],
];

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA1: TxScope;
let scopeA2: TxScope;
let idpOrgId = '';
const users = { u1: '', u2: '', u3: '', u4: '' };
const emps = { e1: '', e2: '', e4: '' };
let costCenterA1 = '';
let costCenterA2 = '';
let travel = '';
let claims: ExpenseClaimsService;

/** Who calls: a principal of `userId` in `scope` holding `grants`. */
const current: { scope: TxScope; userId: string; grants: [Permission, Scope][] } = {
  scope: { tenantId: '', organizationId: '' },
  userId: '',
  grants: OWN,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: {
      userId: current.userId,
      zitadelUserId: `z-${current.userId}`,
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map(current.grants),
    } satisfies Principal,
  }),
};

function as(userId: string, grants: [Permission, Scope][] = OWN, scope: TxScope = scopeA1): void {
  current.scope = scope;
  current.userId = userId;
  current.grants = grants;
}

/** The status and JSON body of a refused call. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected a refusal');
}

const codeOf = (r: { body: unknown }) => (r.body as { code?: string }).code;

function exec(scope: TxScope, query: ReturnType<typeof sql>) {
  return withTx(db, scope, systemActor('test'), (tx) => tx.execute(query));
}

async function insertEmployee(scope: TxScope, userId: string | null, name: string) {
  const id = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, employment_type, created_by, user_id)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`E-${id.slice(0, 8)}`}, ${name},
                'permanent', ${users.u1}, ${userId})`,
  );
  return id;
}

async function insertCategory(
  scope: TxScope,
  name: string,
  receiptRequired: boolean,
  receiptExemptBelowNpr: string | null,
) {
  const id = randomUUID();
  await exec(
    scope,
    sql`WITH account AS (
          INSERT INTO app.expense_accounts (tenant_id, organization_id, code, name, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`EX-${id.slice(0, 8)}`}, ${`${name} account`}, 'active')
          RETURNING id)
        INSERT INTO app.expense_categories (id, tenant_id, organization_id, name, expense_account_id,
          receipt_required, receipt_exempt_below_npr, created_by)
        SELECT ${id}, ${scope.tenantId}, ${scope.organizationId}, ${name}, account.id, ${receiptRequired},
          ${receiptExemptBelowNpr}, ${users.u1}
        FROM account`,
  );
  return id;
}

async function insertLimit(
  categoryId: string,
  basis: 'per_claim' | 'per_day' | 'per_month',
  limitNpr: string,
  onBreach: 'block' | 'escalate',
) {
  await exec(
    scopeA1,
    sql`INSERT INTO app.expense_policy_limits (tenant_id, organization_id, category_id, basis, limit_npr,
          on_breach, effective_from, created_by)
        VALUES (${scopeA1.tenantId}, ${scopeA1.organizationId}, ${categoryId}, ${basis}, ${limitNpr},
          ${onBreach}, '2026-01-01', ${users.u1})`,
  );
}

async function insertRate(currency: 'INR' | 'USD', rateNpr: string, rateDate: string) {
  await exec(
    scopeA1,
    sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, source, rate_date)
        VALUES (${scopeA1.tenantId}, ${currency}, ${rateNpr}, 'test', ${rateDate})`,
  );
}

/** A receipt document of the claim with one version whose scan status is `status`. Returns the document id. */
async function attachReceipt(
  claimId: string,
  status: 'clean' | 'quarantined' | 'infected' = 'clean',
  scope: TxScope = scopeA1,
): Promise<string> {
  const documentId = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scope.tenantId}, ${scope.organizationId}, 'expense_claim', ${claimId})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'receipt.png',
          'image/png', 68, ${`${scope.tenantId}/${randomUUID()}`}, ${status})`,
  );
  return documentId;
}

function line(over: Partial<ExpenseClaimLineInput> = {}): ExpenseClaimLineInput {
  return {
    expenseDate: '2026-12-07',
    categoryId: travel,
    paymentMethod: 'cash',
    currency: 'NPR',
    amount: '1000.00',
    taxAmount: '0',
    receiptDocumentIds: [],
    ...over,
  };
}

const draft = (purpose = 'Client visit') => claims.create({ purpose, costCenterId: costCenterA1 });

/** A claim of the caller with one NPR Travel line and a clean receipt, submitted. */
async function submittedClaim() {
  const claim = await draft('Submitted claim');
  const receipt = await attachReceipt(claim.id);
  const saved = await claims.putLines(claim.id, {
    expectedVersion: claim.version,
    lines: [line({ amount: '100.00', receiptDocumentIds: [receipt] })],
  });
  return claims.submit(claim.id, { expectedVersion: saved.version }, randomUUID());
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scopeA1 = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  const otherEntityId = randomUUID();
  await exec(
    scopeA1,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${scopeA1.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeA2 = { tenantId: scopeA1.tenantId, organizationId: otherEntityId };

  users.u1 = (await createStaffUser(appPool, { ...scopeA1, idpOrgId, roleKeys: ['sales'] })).userId;
  users.u2 = (await createStaffUser(appPool, { ...scopeA1, idpOrgId, roleKeys: ['sales'] })).userId;
  users.u3 = (await createStaffUser(appPool, { ...scopeA1, idpOrgId, roleKeys: ['sales'] })).userId;
  users.u4 = (await createStaffUser(appPool, { ...scopeA2, idpOrgId, roleKeys: ['sales'] })).userId;
  emps.e1 = await insertEmployee(scopeA1, users.u1, 'Rich Receipts');
  emps.e2 = await insertEmployee(scopeA1, users.u2, 'Penny Pincher');
  emps.e4 = await insertEmployee(scopeA2, users.u4, 'Otto Entity');
  costCenterA1 = (await createCostCenter(appPool, { ...scopeA1, name: 'General' })).costCenterId;
  costCenterA2 = (await createCostCenter(appPool, { ...scopeA2, name: 'General' })).costCenterId;
  await insertRate('INR', '1.600000', '2026-01-01');
  await insertRate('USD', '132.450000', '2026-12-01');
  travel = await insertCategory(scopeA1, 'Travel', true, null);

  const audit = new AuditService(db);
  const employeesCaller = new EmployeesCaller();
  const employees = new EmployeesService(
    db,
    employeesCaller,
    audit,
    new StructureReadService(db, employeesCaller, new ReportingLineService()),
  );
  const unused = {} as never;
  const documents = new DocumentsService(db, unused, unused, unused, unused, audit);
  claims = new ExpenseClaimsService(
    db,
    caller,
    employees,
    new MoneyService(db, new SettingsService(db)),
    new NumberingService(),
    documents,
    new ExpensePolicyService(db),
    { submitForApproval: vi.fn(() => Promise.resolve(null as unknown as string)) } as never,
    { get: vi.fn(), cancel: vi.fn() } as never,
    new ReportingLineService(),
    { statusForClaims: vi.fn(() => Promise.resolve(new Map())) } as never,
    () => NOW,
  );
});

beforeEach(() => as(users.u1));

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('expense claims', () => {
  it('W4 create numbers the claim and needs an employee record', async () => {
    const claim = await draft();
    expect(claim.number).toMatch(/^EXP-/);
    expect(claim.status).toBe('draft');
    expect(claim.employee.id).toBe(emps.e1);
    expect(claim.filedBy).toBe(users.u1);
    expect([claim.totalNpr, claim.reimbursableNpr, claim.payableNpr]).toEqual([
      '0.00',
      '0.00',
      '0.00',
    ]);
    expect(() => ExpenseClaimDtoSchema.parse(claim)).not.toThrow();

    as(users.u3);
    const none = await refusal(draft());
    expect(none.status).toBe(409);
    expect(codeOf(none)).toBe('no_employee_record');

    as(users.u1);
    const forOther = await refusal(
      claims.create({ employeeId: emps.e2, purpose: 'Not mine', costCenterId: costCenterA1 }),
    );
    expect(forOther.status).toBe(404);
  });

  /** W5's claim: NPR, INR and USD lines, each with a clean receipt. */
  async function threeCurrencyClaim() {
    const claim = await draft();
    const [r1, r2, r3] = [
      await attachReceipt(claim.id),
      await attachReceipt(claim.id),
      await attachReceipt(claim.id),
    ];
    const saved = await claims.putLines(claim.id, {
      expectedVersion: claim.version,
      lines: [
        line({ currency: 'NPR', amount: '1000.00', receiptDocumentIds: [r1] }),
        line({
          currency: 'INR',
          amount: '500.00',
          paymentMethod: 'personal_card',
          receiptDocumentIds: [r2],
        }),
        line({
          currency: 'USD',
          amount: '10.00',
          paymentMethod: 'company_paid',
          receiptDocumentIds: [r3],
        }),
      ],
    });
    return { claim, saved, receipts: [r1, r2, r3] as const };
  }

  it('W5 saving lines converts each currency and keeps the rate', async () => {
    const { claim, saved, receipts } = await threeCurrencyClaim();
    expect(saved.version).toBe(claim.version + 1);
    const [npr, inr, usd] = saved.lines;
    expect(npr).toMatchObject({
      lineNo: 1,
      currency: 'NPR',
      fxRate: '1.000000',
      amountNpr: '1000.00',
      reimbursable: true,
      receiptDocumentIds: [receipts[0]],
      policyFlags: [],
    });
    expect(inr).toMatchObject({
      lineNo: 2,
      currency: 'INR',
      fxRate: '1.600000',
      amountNpr: '800.00',
      reimbursable: true,
    });
    expect(usd).toMatchObject({
      lineNo: 3,
      currency: 'USD',
      fxRate: '132.450000',
      fxRateDate: '2026-12-01',
      amountNpr: '1324.50',
      reimbursable: false,
      categoryName: 'Travel',
    });
    expect(saved.totalNpr).toBe('3124.50');
    expect(saved.reimbursableNpr).toBe('1800.00');
    expect(saved.payableNpr).toBe('1800.00');
    expect(() => ExpenseClaimDtoSchema.parse(saved)).not.toThrow();
    expect(await claims.get(claim.id)).toEqual(saved);
  });

  it('W6 lines keep their ids, renumber and replace receipts', async () => {
    const { claim, saved } = await threeCurrencyClaim();
    const [npr, inr, usd] = saved.lines;
    if (npr === undefined || inr === undefined || usd === undefined) throw new Error('no lines');
    const again = await claims.putLines(claim.id, {
      expectedVersion: saved.version,
      lines: [
        line({
          id: usd.id,
          currency: 'USD',
          amount: '10.00',
          paymentMethod: 'company_paid',
          receiptDocumentIds: usd.receiptDocumentIds,
        }),
        line({ id: npr.id, currency: 'NPR', amount: '1000.00', receiptDocumentIds: [] }),
      ],
    });
    expect(again.lines.map((l) => [l.id, l.lineNo])).toEqual([
      [usd.id, 1],
      [npr.id, 2],
    ]);
    expect(again.lines[1]?.receiptDocumentIds).toEqual([]);
    const inrReceipts = await withTx(
      db,
      scopeA1,
      systemActor('test'),
      async (tx) =>
        await tx
          .select()
          .from(expenseClaimReceipts)
          .where(
            scoped(scopeA1).where(expenseClaimReceipts, eq(expenseClaimReceipts.lineId, inr.id)),
          ),
      READ_ONLY,
    );
    expect(inrReceipts).toEqual([]);
    expect(again.totalNpr).toBe('2324.50');
  });

  it('W7 only draft and returned claims change', async () => {
    const submitted = await submittedClaim();
    expect(submitted.status).toBe('submitted');
    const attempts = [
      claims.update(submitted.id, {
        expectedVersion: submitted.version,
        claim: { purpose: 'Changed' },
      }),
      claims.putLines(submitted.id, { expectedVersion: submitted.version, lines: [] }),
      claims.submit(submitted.id, { expectedVersion: submitted.version }, randomUUID()),
    ];
    const results = await Promise.all(attempts.map(refusal));
    for (const r of results) {
      expect(r.status).toBe(409);
      expect(codeOf(r)).toBe('expense_claim_not_editable');
    }
  });

  it('W8 submit refreshes the rates, checks receipts and moves to submitted', async () => {
    const claim = await draft('USD trip');
    const receipt = await attachReceipt(claim.id);
    const saved = await claims.putLines(claim.id, {
      expectedVersion: claim.version,
      lines: [line({ currency: 'USD', amount: '10.00', receiptDocumentIds: [receipt] })],
    });
    expect(saved.lines[0]?.fxRate).toBe('132.450000');
    await insertRate('USD', '133.000000', '2026-12-05');

    const submitted = await claims.submit(claim.id, { expectedVersion: saved.version }, 'k1');
    expect(submitted.status).toBe('submitted');
    expect(submitted.submittedAt).toBe(NOW.toISOString());
    expect(submitted.approvalRequestId).toBeNull();
    expect(submitted.lines[0]).toMatchObject({
      fxRate: '133.000000',
      fxRateDate: '2026-12-05',
      amountNpr: '1330.00',
    });
    expect(submitted.totalNpr).toBe('1330.00');
    const replay = await claims.submit(claim.id, { expectedVersion: saved.version }, 'k1');
    expect(replay).toEqual(submitted);

    const empty = await draft('Nothing yet');
    const emptyRefusal = await refusal(
      claims.submit(empty.id, { expectedVersion: empty.version }, randomUUID()),
    );
    expect(emptyRefusal).toEqual({
      status: 409,
      body: { code: 'expense_claim_empty', message: 'Add at least one line before you submit.' },
    });

    const scanning = await draft('Receipt still scanning');
    const pending = await attachReceipt(scanning.id, 'quarantined');
    const scanningSaved = await claims.putLines(scanning.id, {
      expectedVersion: scanning.version,
      lines: [line({ receiptDocumentIds: [pending] })],
    });
    const notClean = await refusal(
      claims.submit(scanning.id, { expectedVersion: scanningSaved.version }, randomUUID()),
    );
    expect(notClean).toEqual({
      status: 409,
      body: {
        code: 'expense_receipt_required',
        message: 'Line 1 needs a receipt that has passed the file check.',
      },
    });
  });

  it('rejects a conversion beyond the claim storage limit as a money validation error', async () => {
    const claim = await draft('Too large');
    const result = await refusal(
      claims.putLines(claim.id, {
        expectedVersion: claim.version,
        lines: [line({ currency: 'USD', amount: '9999999999999999.99' })],
      }),
    );
    expect(result).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'The claim total is too large.' },
    });
  });

  it('W8b an infected receipt is refused on save', async () => {
    const claim = await draft('Infected receipt');
    const infected = await attachReceipt(claim.id, 'infected');
    const r = await refusal(
      claims.putLines(claim.id, {
        expectedVersion: claim.version,
        lines: [line({ receiptDocumentIds: [infected] })],
      }),
    );
    expect(r.status).toBe(409);
    expect(codeOf(r)).toBe('document_infected');
  });

  it('W9 limits flag on save and block or escalate on submit', async () => {
    // Its own category, so these limits never touch the claims of the other tests.
    const limited = await insertCategory(scopeA1, `Travel ${randomUUID().slice(0, 6)}`, true, null);
    await insertLimit(limited, 'per_claim', '1000.00', 'escalate');

    const first = await draft('Over the soft limit');
    const r1 = await attachReceipt(first.id);
    const saved = await claims.putLines(first.id, {
      expectedVersion: first.version,
      lines: [line({ categoryId: limited, amount: '1500.00', receiptDocumentIds: [r1] })],
    });
    expect(saved.lines[0]?.policyFlags).toEqual(['over_limit_escalate']);
    expect(saved.overPolicy).toBe(true);
    const submitted = await claims.submit(
      first.id,
      { expectedVersion: saved.version },
      randomUUID(),
    );
    expect(submitted.status).toBe('submitted');
    expect(submitted.overPolicy).toBe(true);

    await insertLimit(limited, 'per_claim', '2000.00', 'block');
    const second = await draft('Over the hard limit');
    const r2 = await attachReceipt(second.id);
    const secondSaved = await claims.putLines(second.id, {
      expectedVersion: second.version,
      lines: [line({ categoryId: limited, amount: '2500.00', receiptDocumentIds: [r2] })],
    });
    expect(secondSaved.lines[0]?.policyFlags).toEqual(['over_limit_block', 'over_limit_escalate']);
    const blocked = await refusal(
      claims.submit(second.id, { expectedVersion: secondSaved.version }, randomUUID()),
    );
    expect(blocked).toEqual({
      status: 409,
      body: { code: 'expense_over_limit', message: 'Line 1 is over the spending limit.' },
    });
  });

  it('W10 cancel follows the state table', async () => {
    const fresh = await draft('To cancel');
    const cancelled = await claims.cancel(fresh.id, { expectedVersion: fresh.version });
    expect(cancelled.status).toBe('cancelled');

    const submitted = await submittedClaim();
    expect((await claims.cancel(submitted.id, { expectedVersion: submitted.version })).status).toBe(
      'cancelled',
    );

    const again = await refusal(claims.cancel(fresh.id, { expectedVersion: cancelled.version }));
    expect(again).toEqual({
      status: 409,
      body: {
        code: 'expense_claim_status_invalid',
        message: 'This claim cannot be cancelled now.',
      },
    });
  });

  it('W11 people see their own claims only; all needs the all grant', async () => {
    const mine = await draft('Mine');
    as(users.u2);
    const theirs = await draft('Theirs');
    as(users.u4, OWN, scopeA2);
    const otherEntity = await claims.create({
      purpose: 'Other entity',
      costCenterId: costCenterA2,
    });

    as(users.u1);
    const listed = await claims.list({ view: 'mine', limit: 200, offset: 0 });
    expect(listed.items.every((i) => i.employee.id === emps.e1)).toBe(true);
    expect(listed.items.map((i) => i.id)).toContain(mine.id);
    expect(listed.total).toBe(listed.items.length);
    expect((await refusal(claims.get(theirs.id))).status).toBe(404);
    expect((await refusal(claims.list({ view: 'all', limit: 50, offset: 0 }))).status).toBe(403);
    expect(await claims.list({ view: 'team', limit: 50, offset: 0 })).toEqual({
      items: [],
      total: 0,
    });

    as(users.u3, [['expense.read', 'all']]);
    const all = await claims.list({ view: 'all', limit: 200, offset: 0 });
    const ids = all.items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining([mine.id, theirs.id]));
    expect(ids).not.toContain(otherEntity.id);
    const onlyE2 = await claims.list({ view: 'all', employeeId: emps.e2, limit: 200, offset: 0 });
    expect(onlyE2.items.map((i) => i.id)).toEqual([theirs.id]);
    expect((await claims.get(theirs.id)).id).toBe(theirs.id);
  });
});

describe('the worker graph', () => {
  const saved = { ...process.env };
  afterAll(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });

  it('W12 the worker can load the people jobs graph', async () => {
    // ConfigModule.forRoot() reads process.env when worker.module is evaluated (worker.module.boot.test.ts).
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'expenses-worker-test-files',
    });
    const { WorkerModule } = await import('../../worker.module');
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    try {
      expect(moduleRef.get(ExpenseConfigService, { strict: false })).toBeInstanceOf(
        ExpenseConfigService,
      );
      expect(moduleRef.get(ExpensePolicyService, { strict: false })).toBeInstanceOf(
        ExpensePolicyService,
      );
      expect(() => moduleRef.get(ExpenseClaimsService, { strict: false })).toThrow();
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
