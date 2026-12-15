// Manual journal workflow on the migrated PostgreSQL test database. Run with:
// pnpm --filter @bos/api exec vitest run src/modules/gl/manual-journals/gl-manual-journals.integration.test.ts
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  EligibleSnapshotSchema,
  type CreateManualJournalBody,
  type ManualJournalLineInput,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  approvalSteps,
  createStaffUser,
  fiscalPeriods,
  fiscalYears,
  glAccounts,
  journalLines,
  journals,
  manualJournals,
  postingEvents,
} from '@bos/db';
import { HttpException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PeriodGuard } from '../../ledger/period-guard';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { GlManualJournalSubject } from './gl-manual-journal.subject';
import { GL_MANUAL_JOURNAL_WORKFLOW_SPEC } from './gl-manual-journals.rules';
import { GlManualJournalsService } from './gl-manual-journals.service';
import { pendingManualJournalsCheck } from './manual-journals.close-check';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const DATE = '2026-11-09';
const now = new Date('2026-12-14T04:00:00Z');

let h: LoaderHarness;
let w: World;
let service: GlManualJournalsService;
let approvals: ApprovalsService;
let audit: AuditService;
let accountDebit = '';
let accountCredit = '';
let accountControl = '';
let retiredAccount = '';
let nonPostableAccount = '';
let futureAccount = '';
let otherEntityAccount = '';
let periodId = '';
let periodIdLater = '';

const U: Record<
  | 'accountant'
  | 'accountant2'
  | 'finance1'
  | 'finance2'
  | 'management1'
  | 'management2'
  | 'founder',
  string
> = {
  accountant: '',
  accountant2: '',
  finance1: '',
  finance2: '',
  management1: '',
  management2: '',
  founder: '',
};

const current: { userId: string; role: RoleKey; inB: boolean; grants?: Map<Permission, Scope> } = {
  userId: '',
  role: 'accountant',
  inB: false,
};

const scopeOf = (): TxScope => w.scope;
const as = (userId: string, role: RoleKey): void => {
  current.userId = userId;
  current.role = role;
};
const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeOf(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId: w.idpOrgId,
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: current.grants ?? grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeOf(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'manual-journals-test' },
    principal: principalNow(),
  }),
};

let onlyFinance1 = false;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const directory = {
  userIdsWithRole: async (
    scope: TxScope,
    role: string,
    q?: Parameters<
      import('../../../platform/authz/user-directory').UserDirectory['userIdsWithRole']
    >[2],
  ): Promise<string[]> => {
    const runner = q ?? h.db;
    const { rows } = await runner.execute<{ user_id: string }>(sql`
      SELECT ur.user_id FROM app.user_roles ur
      JOIN app.user_entities ue ON ue.tenant_id = ur.tenant_id AND ue.user_id = ur.user_id
      WHERE ur.tenant_id = ${scope.tenantId} AND ue.organization_id = ${scope.organizationId}
        AND ur.role_key = ${role}
      ORDER BY ur.user_id`);
    const ids = rows.map((row) => row.user_id);
    return role === 'finance' && onlyFinance1 ? ids.filter((id) => id === U.finance1) : ids;
  },
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const seed = systemActor('gl-manual-journals-test');
const exec = <T>(fn: (tx: DbTransaction) => Promise<T>) => withTx(h.db, w.scope, seed, fn);
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(h.db, w.scope, seed, fn, READ_ONLY);
const key = () => randomUUID();

async function httpErrorOf(run: Promise<unknown>): Promise<HttpException> {
  try {
    await run;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

const codeOf = (error: HttpException) => (error.getResponse() as { code?: string }).code;

function line(
  glAccountId: string,
  side: 'debit' | 'credit',
  amount: string,
  extra: Partial<ManualJournalLineInput> = {},
): ManualJournalLineInput {
  return { glAccountId, side, currency: 'NPR', amount, fxRate: '1', ...extra };
}

function body(
  lines: readonly ManualJournalLineInput[],
  over: Partial<CreateManualJournalBody> = {},
): CreateManualJournalBody {
  return {
    kind: 'adjustment',
    accountingDate: DATE,
    memo: 'Month end adjustment',
    lines: [...lines],
    ...over,
  };
}

async function draft(
  lines: readonly ManualJournalLineInput[] = [
    line(accountDebit, 'debit', '1000.00'),
    line(accountCredit, 'credit', '1000.00'),
  ],
  over: Partial<CreateManualJournalBody> = {},
  user = U.accountant,
  role: RoleKey = 'accountant',
) {
  as(user, role);
  return service.create(body(lines, over), key());
}

async function versionOf(requestId: string): Promise<number> {
  const [row] = await read((tx) =>
    tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  if (!row) throw new Error(`approval request ${requestId} was not found`);
  return row.version;
}

async function decide(
  requestId: string,
  userId: string,
  role: RoleKey,
  action: 'approve' | 'return' | 'reject',
) {
  as(userId, role);
  const result = await approvals.act(
    requestId,
    action === 'approve'
      ? { action, expectedVersion: await versionOf(requestId) }
      : {
          action,
          comment: 'Please review this journal',
          expectedVersion: await versionOf(requestId),
        },
    key(),
  );
  return result;
}

async function stepRoles(requestId: string): Promise<string[]> {
  const rows = await read((tx) =>
    tx
      .select({ roleKey: approvalSteps.roleKey })
      .from(approvalSteps)
      .where(eq(approvalSteps.requestId, requestId))
      .orderBy(asc(approvalSteps.seq)),
  );
  return rows.map((row) => {
    if (row.roleKey === null) throw new Error('manual journal approval step has no role key');
    return row.roleKey;
  });
}

async function oneOpenJournal(overrides: Partial<CreateManualJournalBody> = {}) {
  const result = await draft(
    [line(accountDebit, 'debit', '1000.00'), line(accountCredit, 'credit', '1000.00')],
    overrides,
  );
  as(U.accountant, 'accountant');
  return service.submit(result.id, { expectedVersion: result.version }, key());
}

async function setBookState(
  state: 'setup' | 'trial',
  policy: 'refuse' | 'first_open_period' = 'refuse',
  booksStartDate: string | null = null,
) {
  await exec(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, books_start_date, late_date_policy)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${state}, 1, ${booksStartDate}, ${policy})
      ON CONFLICT (tenant_id, organization_id) DO UPDATE
        SET state = EXCLUDED.state, books_start_date = EXCLUDED.books_start_date,
            late_date_policy = EXCLUDED.late_date_policy`);
  });
}

async function factsOf(requestId: string): Promise<unknown> {
  const [request] = await read((tx) =>
    tx
      .select({ facts: approvalRequests.facts })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  return request?.facts;
}

async function setPeriodStatus(status: 'open' | 'soft_closed') {
  await exec(async (tx) => {
    await tx
      .update(fiscalPeriods)
      .set({
        status,
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        softClosedAt: status === 'soft_closed' ? now : null,
        softClosedBy: status === 'soft_closed' ? U.finance2 : null,
        updatedAt: now,
      })
      .where(eq(fiscalPeriods.id, periodId));
    await tx
      .update(fiscalPeriods)
      .set({
        status: 'open',
        startDate: '2026-12-01',
        endDate: '2027-01-01',
        softClosedAt: null,
        softClosedBy: null,
      })
      .where(eq(fiscalPeriods.id, periodIdLater));
  });
}

async function auditCount(action: string, id: string): Promise<number> {
  const { rows } = await h.ownerPool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit.audit_events WHERE tenant_id = $1 AND action = $2 AND entity_id = $3',
    [w.scope.tenantId, action, id],
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  w = await h.newWorld();
  await h.seedBooks(w, { state: 'trial' });

  U.accountant = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['accountant'] })
  ).userId;
  U.accountant2 = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['accountant'] })
  ).userId;
  U.finance1 = w.user.id;
  U.finance2 = w.verifierUserId;
  U.management1 = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['management'] })
  ).userId;
  U.management2 = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['management'] })
  ).userId;
  U.founder = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['founder'] })
  ).userId;

  const newAccount = async (
    code: string,
    over: Partial<typeof glAccounts.$inferInsert> = {},
  ): Promise<string> => {
    const [row] = await exec((tx) =>
      tx
        .insert(glAccounts)
        .values({
          ...w.scope,
          code,
          name: `Manual journal ${code}`,
          type: 'expense',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
          ...over,
        })
        .returning({ id: glAccounts.id }),
    );
    return row!.id;
  };
  accountDebit = await newAccount('6200');
  accountCredit = await newAccount('4100', { type: 'income', normalSide: 'credit' });
  retiredAccount = await newAccount('6201', { status: 'retired', retiredAt: now });
  nonPostableAccount = await newAccount('6202', { isPostable: false });
  futureAccount = await newAccount('6203', { effectiveFrom: '2027-01-01' });
  const [control] = await read((tx) =>
    tx
      .select({ id: glAccounts.id })
      .from(glAccounts)
      .where(and(eq(glAccounts.tenantId, w.scope.tenantId), eq(glAccounts.code, 'R-ar_control'))),
  );
  accountControl = control!.id;

  const otherOrganizationId = randomUUID();
  await exec((tx) =>
    tx.execute(sql`
    INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
    VALUES (${otherOrganizationId}, ${w.scope.tenantId}, ${otherOrganizationId}, ${`MJ-${otherOrganizationId.slice(0, 8)}`},
            'Second entity', 'Second entity Ltd', false)`),
  );
  const [otherAccount] = await withTx(
    h.db,
    { tenantId: w.scope.tenantId, organizationId: otherOrganizationId },
    seed,
    (tx) =>
      tx
        .insert(glAccounts)
        .values({
          tenantId: w.scope.tenantId,
          organizationId: otherOrganizationId,
          code: '6204',
          name: 'Other entity account',
          type: 'expense',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id }),
  );
  otherEntityAccount = otherAccount!.id;

  await exec(async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...w.scope,
        label: '2083/84',
        startDate: '2026-04-14',
        endDate: '2027-04-13',
        createdBy: U.finance1,
      })
      .returning({ id: fiscalYears.id });
    const [period] = await tx
      .insert(fiscalPeriods)
      .values({
        ...w.scope,
        fiscalYearId: year!.id,
        periodNo: 4,
        bsYear: 2083,
        bsMonth: 4,
        name: 'Kartik 2083',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      })
      .returning({ id: fiscalPeriods.id });
    const [later] = await tx
      .insert(fiscalPeriods)
      .values({
        ...w.scope,
        fiscalYearId: year!.id,
        periodNo: 5,
        bsYear: 2083,
        bsMonth: 5,
        name: 'Mangsir 2083',
        startDate: '2026-12-01',
        endDate: '2027-01-01',
      })
      .returning({ id: fiscalPeriods.id });
    periodId = period!.id;
    periodIdLater = later!.id;
  });

  audit = new AuditService(h.db);
  const directoryService = directory as never;
  approvals = new ApprovalsService(h.db, audit, notify, directoryService, caller, () => now);
  const admin = new ApprovalsAdminService(h.db, audit, caller, () => now);
  const publisher = new ApprovalsAdminService(h.db, audit, asSecondPerson(caller), () => now);
  as(U.founder, 'founder');
  await admin.createWorkflow({
    key: 'gl_manual_journal',
    name: 'Manual journal approval',
    spec: GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
  });
  await publisher.publish('gl_manual_journal', 1, SKIP_LIVE_PUBLISHER_CHECK);

  service = new GlManualJournalsService(
    h.db,
    caller,
    audit,
    approvals,
    new NumberingService(),
    new LedgerService(),
    new PeriodGuard(),
  );
  approvals.registerSubject(new GlManualJournalSubject(service));
}, 180_000);

afterAll(async () => {
  await h?.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  current.inB = false;
  delete current.grants;
  onlyFinance1 = false;
  as(U.accountant, 'accountant');
  await setBookState('trial', 'refuse');
  await setPeriodStatus('open');
});

describe('drafts', () => {
  it('I1 saves an unbalanced draft with NPR amounts and no number', async () => {
    const created = await draft([
      { ...line(accountDebit, 'debit', '10.00'), currency: 'USD', fxRate: '133.456789' },
      { ...line(accountCredit, 'credit', '9.00'), currency: 'USD', fxRate: '133.456789' },
    ]);
    expect(created).toMatchObject({
      status: 'draft',
      number: null,
      totalDebitNpr: '1334.57',
      totalCreditNpr: '1201.11',
    });
    expect(created.lines.map((row) => row.amountNpr)).toEqual(['1334.57', '1201.11']);
    expect(await auditCount('gl.manual_journal.created', created.id)).toBe(1);
  });

  it.each([
    ['retired', () => retiredAccount],
    ['not postable', () => nonPostableAccount],
    ['another entity', () => otherEntityAccount],
    ['not yet effective', () => futureAccount],
  ] as const)('I2 refuses an account that is %s and writes no journal', async (_name, getId) => {
    const before = await read((tx) =>
      tx
        .select({ id: manualJournals.id })
        .from(manualJournals)
        .where(eq(manualJournals.tenantId, w.scope.tenantId)),
    );
    const error = await httpErrorOf(
      service.create(
        body([line(getId(), 'debit', '100.00'), line(accountCredit, 'credit', '100.00')]),
        key(),
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(codeOf(error)).toBe('manual_journal_account_invalid');
    expect(error.getResponse()).toMatchObject({ details: { line: '1' } });
    expect(
      await read((tx) =>
        tx
          .select({ id: manualJournals.id })
          .from(manualJournals)
          .where(eq(manualJournals.tenantId, w.scope.tenantId)),
      ),
    ).toHaveLength(before.length);
  });

  it('I3 replaces draft lines and refuses a stale version or a submitted journal', async () => {
    const created = await draft([
      line(accountDebit, 'debit', '1.00'),
      line(accountCredit, 'credit', '1.00'),
    ]);
    const updated = await service.update(
      created.id,
      {
        expectedVersion: created.version,
        journal: body([
          line(accountDebit, 'debit', '5.00'),
          line(accountCredit, 'credit', '2.00'),
          line(accountCredit, 'credit', '3.00'),
        ]),
      },
      key(),
    );
    expect(updated.version).toBe(2);
    expect(updated.lines).toHaveLength(3);
    const stale = await httpErrorOf(
      service.update(
        created.id,
        {
          expectedVersion: created.version,
          journal: body([
            line(accountDebit, 'debit', '1.00'),
            line(accountCredit, 'credit', '1.00'),
          ]),
        },
        key(),
      ),
    );
    expect(stale.getStatus()).toBe(409);
    expect(codeOf(stale)).toBe('conflict');
    as(U.accountant, 'accountant');
    const submitted = await service.submit(created.id, { expectedVersion: updated.version }, key());
    const afterSubmit = await httpErrorOf(
      service.update(
        created.id,
        {
          expectedVersion: submitted.version,
          journal: body([
            line(accountDebit, 'debit', '1.00'),
            line(accountCredit, 'credit', '1.00'),
          ]),
        },
        key(),
      ),
    );
    expect(afterSubmit.getStatus()).toBe(409);
    expect(codeOf(afterSubmit)).toBe('invalid_transition');
  });

  it('I15 discards a draft and refuses to discard a pending journal', async () => {
    const created = await draft();
    const discarded = await service.discard(
      created.id,
      { expectedVersion: created.version },
      key(),
    );
    expect(discarded.status).toBe('discarded');
    const pending = await oneOpenJournal();
    const error = await httpErrorOf(
      service.discard(pending.id, { expectedVersion: pending.version }, key()),
    );
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('invalid_transition');
  });
});

describe('submit refusals', () => {
  it('I4 refuses an unbalanced draft and leaves it unnumbered without an approval request', async () => {
    const created = await draft([
      { ...line(accountDebit, 'debit', '10.00'), currency: 'USD', fxRate: '133.456789' },
      { ...line(accountCredit, 'credit', '9.00'), currency: 'USD', fxRate: '133.456789' },
    ]);
    const error = await httpErrorOf(
      service.submit(created.id, { expectedVersion: created.version }, key()),
    );
    expect(error.getStatus()).toBe(422);
    expect(codeOf(error)).toBe('manual_journal_unbalanced');
    expect(error.getResponse()).toMatchObject({
      details: { debitNpr: '1334.57', creditNpr: '1201.11' },
    });
    expect(await service.get(created.id)).toMatchObject({
      status: 'draft',
      number: null,
      approvalRequestId: null,
    });
  });

  it('I5 refuses a control account without a party, then accepts it with its customer', async () => {
    const created = await draft([
      line(accountControl, 'debit', '500.00'),
      line(accountCredit, 'credit', '500.00'),
    ]);
    const error = await httpErrorOf(
      service.submit(created.id, { expectedVersion: created.version }, key()),
    );
    expect(codeOf(error)).toBe('manual_journal_control_account');
    expect(error.getResponse()).toMatchObject({ details: { line: '1' } });
    const updated = await service.update(
      created.id,
      {
        expectedVersion: created.version,
        journal: body([
          line(accountControl, 'debit', '500.00', { customerPartyId: w.customerId }),
          line(accountCredit, 'credit', '500.00'),
        ]),
      },
      key(),
    );
    as(U.accountant, 'accountant');
    expect(
      (await service.submit(created.id, { expectedVersion: updated.version }, key())).status,
    ).toBe('pending_approval');
  });

  it('I6 refuses submit when books are missing or still in setup', async () => {
    const prior = {
      world: w,
      users: { ...U },
      debit: accountDebit,
      credit: accountCredit,
      control: accountControl,
      retired: retiredAccount,
      nonPostable: nonPostableAccount,
      future: futureAccount,
      other: otherEntityAccount,
    };
    try {
      w = await h.newWorld();
      U.finance1 = w.user.id;
      U.finance2 = w.verifierUserId;
      U.accountant = (
        await createStaffUser(h.appPool, {
          ...w.scope,
          idpOrgId: w.idpOrgId,
          roleKeys: ['accountant'],
        })
      ).userId;
      U.founder = (
        await createStaffUser(h.appPool, {
          ...w.scope,
          idpOrgId: w.idpOrgId,
          roleKeys: ['founder'],
        })
      ).userId;
      const newAccount = async (code: string) => {
        const [row] = await exec((tx) =>
          tx
            .insert(glAccounts)
            .values({
              ...w.scope,
              code,
              name: `No books ${code}`,
              type: code === '4100' ? 'income' : 'expense',
              normalSide: code === '4100' ? 'credit' : 'debit',
              effectiveFrom: '2000-01-01',
            })
            .returning({ id: glAccounts.id }),
        );
        return row!.id;
      };
      accountDebit = await newAccount('6200');
      accountCredit = await newAccount('4100');
      const admin = new ApprovalsAdminService(h.db, audit, caller, () => now);
      const publisher = new ApprovalsAdminService(h.db, audit, asSecondPerson(caller), () => now);
      as(U.founder, 'founder');
      await admin.createWorkflow({
        key: 'gl_manual_journal',
        name: 'Manual journal approval',
        spec: GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
      });
      await publisher.publish('gl_manual_journal', 1, SKIP_LIVE_PUBLISHER_CHECK);
      const created = await draft();
      const missing = await httpErrorOf(
        service.submit(created.id, { expectedVersion: created.version }, key()),
      );
      expect(missing.getStatus()).toBe(409);
      expect(codeOf(missing)).toBe('books_not_started');
      await setBookState('setup');
      const setup = await httpErrorOf(
        service.submit(created.id, { expectedVersion: created.version }, key()),
      );
      expect(setup.getStatus()).toBe(409);
      expect(codeOf(setup)).toBe('books_not_started');
    } finally {
      w = prior.world;
      Object.assign(U, prior.users);
      accountDebit = prior.debit;
      accountCredit = prior.credit;
      accountControl = prior.control;
      retiredAccount = prior.retired;
      nonPostableAccount = prior.nonPostable;
      futureAccount = prior.future;
      otherEntityAccount = prior.other;
      as(U.accountant, 'accountant');
    }
  });

  it('I7 refuses dates in a closed period under refuse and first-open-period policies', async () => {
    await setPeriodStatus('soft_closed');
    const created = await draft();
    const refused = await httpErrorOf(
      service.submit(created.id, { expectedVersion: created.version }, key()),
    );
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('PERIOD_CLOSED');
    expect(refused.getResponse()).toMatchObject({ details: { periodName: 'Kartik 2083' } });
    await setBookState('trial', 'first_open_period');
    const firstOpen = await httpErrorOf(
      service.submit(created.id, { expectedVersion: created.version }, key()),
    );
    expect(firstOpen.getStatus()).toBe(409);
    expect(codeOf(firstOpen)).toBe('PERIOD_CLOSED');
  });

  it('allows only an opening journal on the day before the books start when periods exist', async () => {
    await setBookState('trial', 'refuse', '2026-11-01');
    const openingDraft = await draft(undefined, {
      kind: 'opening',
      accountingDate: '2026-10-31',
    });
    const pending = await service.submit(
      openingDraft.id,
      { expectedVersion: openingDraft.version },
      key(),
    );
    expect(pending.status).toBe('pending_approval');
    if (pending.approvalRequestId === null)
      throw new Error('opening journal has no approval request');
    await decide(pending.approvalRequestId, U.finance1, 'finance', 'approve');
    expect((await service.get(openingDraft.id)).status).toBe('posted');
    const events = await read((tx) =>
      tx.select().from(postingEvents).where(eq(postingEvents.sourceId, openingDraft.id)),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.accountingDate).toBe('2026-10-31');

    const adjustment = await draft(undefined, { accountingDate: '2026-10-31' });
    const adjustmentError = await httpErrorOf(
      service.submit(adjustment.id, { expectedVersion: adjustment.version }, key()),
    );
    expect(codeOf(adjustmentError)).toBe('period_not_set_up');

    // The opening-journal unique index intentionally blocks a second live opening journal. Reverse the first one
    // after its posting assertions so this test reaches the separate out-of-range date check below.
    as(U.accountant, 'accountant');
    const reversal = await service.reverse(
      openingDraft.id,
      {
        expectedVersion: (await service.get(openingDraft.id)).version,
        accountingDate: '2026-11-01',
        reason: 'Clear the opening journal for the earlier-date check',
      },
      key(),
    );
    if (reversal.approvalRequestId === null)
      throw new Error('opening journal reversal has no approval request');
    await decide(reversal.approvalRequestId, U.finance2, 'finance', 'approve');
    expect(await service.get(openingDraft.id)).toMatchObject({ status: 'reversed' });

    const tooEarly = await draft(undefined, { kind: 'opening', accountingDate: '2026-10-30' });
    const tooEarlyError = await httpErrorOf(
      service.submit(tooEarly.id, { expectedVersion: tooEarly.version }, key()),
    );
    expect(codeOf(tooEarlyError)).toBe('period_not_set_up');
  });

  it('I17 refuses a submit with no other approver and rolls back its number', async () => {
    onlyFinance1 = true;
    const created = await draft(
      [line(accountDebit, 'debit', '100.00'), line(accountCredit, 'credit', '100.00')],
      {},
      U.finance1,
      'finance',
    );
    const before = await read((tx) =>
      tx.execute<{ next_value: number }>(sql`
      SELECT next_value FROM app.number_series WHERE tenant_id = ${w.scope.tenantId}
        AND organization_id = ${w.scope.organizationId} AND key = 'MJ'`),
    );
    const error = await httpErrorOf(
      service.submit(created.id, { expectedVersion: created.version }, key()),
    );
    expect(error.getStatus()).toBe(422);
    expect(codeOf(error)).toBe('NO_ELIGIBLE_APPROVER');
    expect(await service.get(created.id)).toMatchObject({ status: 'draft', number: null });
    const after = await read((tx) =>
      tx.execute<{ next_value: number }>(sql`
      SELECT next_value FROM app.number_series WHERE tenant_id = ${w.scope.tenantId}
        AND organization_id = ${w.scope.organizationId} AND key = 'MJ'`),
    );
    expect(after.rows).toEqual(before.rows);
    onlyFinance1 = false;
    as(U.finance1, 'finance');
    const pending = await service.submit(created.id, { expectedVersion: created.version }, key());
    expect(pending.seq).toBe(Number(before.rows[0]?.next_value ?? 1));
    expect(pending.number).toMatch(new RegExp(`-${String(pending.seq).padStart(5, '0')}$`));
  });
});

describe('approval and posting', () => {
  it('I8 numbers the journal, sends its facts, and excludes the preparer', async () => {
    const pending = await oneOpenJournal();
    expect(pending.status).toBe('pending_approval');
    expect(pending.number).toMatch(/^MJ-\d{4}\/\d{2}-\d{5}$/);
    expect(pending.preparedBy).toBe(U.accountant);
    expect(await factsOf(pending.approvalRequestId!)).toEqual({
      amountNpr: '1000.00',
      kind: 'adjustment',
      requesterIsFounder: false,
    });
    expect(await stepRoles(pending.approvalRequestId!)).toEqual(['finance']);
    const snapshot = EligibleSnapshotSchema.parse(
      (
        await read((tx) =>
          tx
            .select({ eligibleSnapshot: approvalRequests.eligibleSnapshot })
            .from(approvalRequests)
            .where(eq(approvalRequests.id, pending.approvalRequestId!)),
        )
      )[0]?.eligibleSnapshot,
    );
    expect(snapshot.steps[0]?.eligible.map((person) => person.userId)).not.toContain(U.accountant);
  });

  it('I9 refuses approval by the preparer and keeps the journal pending', async () => {
    const pending = await draft(
      [line(accountDebit, 'debit', '1000.00'), line(accountCredit, 'credit', '1000.00')],
      {},
      U.finance1,
      'finance',
    );
    as(U.finance1, 'finance');
    const submitted = await service.submit(pending.id, { expectedVersion: pending.version }, key());
    const error = await httpErrorOf(
      decide(submitted.approvalRequestId!, U.finance1, 'finance', 'approve'),
    );
    expect(error.getStatus()).toBe(403);
    expect(codeOf(error)).toBe('forbidden');
    expect(await service.get(pending.id)).toMatchObject({ status: 'pending_approval' });
  });

  it('I10 posts approval as one event and the engine writes a balanced journal', async () => {
    const pending = await oneOpenJournal();
    await decide(pending.approvalRequestId!, U.finance1, 'finance', 'approve');
    const posted = await service.get(pending.id);
    expect(posted.status).toBe('posted');
    expect(posted.postedAt).not.toBeNull();
    const events = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceType, 'manual_journal'),
            eq(postingEvents.sourceId, pending.id),
          ),
        ),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'finance.manual_journal.posted',
      sourceType: 'manual_journal',
    });
    const result = await h.postAll(w);
    expect(Object.values(result)).toContain('posted');
    const saved = await service.get(pending.id);
    expect(saved.journalId).not.toBeNull();
    const lines = await read((tx) =>
      tx
        .select({
          debitNpr: journalLines.debitNpr,
          creditNpr: journalLines.creditNpr,
          glAccountId: journalLines.glAccountId,
        })
        .from(journalLines)
        .where(eq(journalLines.journalId, saved.journalId!)),
    );
    expect(lines).toHaveLength(2);
    expect(lines.reduce((sum, row) => sum + Number(row.debitNpr), 0)).toBe(1000);
    expect(lines.reduce((sum, row) => sum + Number(row.creditNpr), 0)).toBe(1000);
    expect(lines.map((row) => row.glAccountId)).toEqual(
      expect.arrayContaining([accountDebit, accountCredit]),
    );
    expect(await auditCount('gl.manual_journal.posted', pending.id)).toBe(1);
  });

  it('I11 returns to draft with the number, then rejects terminally', async () => {
    const pending = await oneOpenJournal();
    const number = pending.number;
    await decide(pending.approvalRequestId!, U.finance1, 'finance', 'return');
    const returned = await service.get(pending.id);
    expect(returned).toMatchObject({ status: 'draft', number, approvalRequestId: null });
    as(U.accountant, 'accountant');
    const resubmitted = await service.submit(
      pending.id,
      { expectedVersion: returned.version },
      key(),
    );
    expect(resubmitted.number).toBe(number);
    await decide(resubmitted.approvalRequestId!, U.finance1, 'finance', 'reject');
    expect(await service.get(pending.id)).toMatchObject({ status: 'rejected', number });
    expect(await auditCount('gl.manual_journal.rejected', pending.id)).toBe(2);
  });

  it('I12 routes management and Founder thresholds, including the Founder-prepared adjustment', async () => {
    const management = await oneOpenJournal({
      lines: [line(accountDebit, 'debit', '150000.00'), line(accountCredit, 'credit', '150000.00')],
    });
    expect(await stepRoles(management.approvalRequestId!)).toEqual(['finance', 'management']);

    const founderPrepared = await draft(
      [line(accountDebit, 'debit', '1500000.00'), line(accountCredit, 'credit', '1500000.00')],
      {},
      U.founder,
      'founder',
    );
    as(U.founder, 'founder');
    const founderPending = await service.submit(
      founderPrepared.id,
      { expectedVersion: founderPrepared.version },
      key(),
    );
    expect(await stepRoles(founderPending.approvalRequestId!)).toEqual([
      'finance',
      'management',
      'management',
    ]);
    expect(await factsOf(founderPending.approvalRequestId!)).toMatchObject({
      requesterIsFounder: true,
    });

    const accountantPrepared = await oneOpenJournal({
      lines: [
        line(accountDebit, 'debit', '1500000.00'),
        line(accountCredit, 'credit', '1500000.00'),
      ],
    });
    expect(await stepRoles(accountantPrepared.approvalRequestId!)).toEqual([
      'finance',
      'management',
      'founder',
    ]);
  });

  it('I18 refuses approval when the period closes after submit and records no posting event', async () => {
    const pending = await oneOpenJournal();
    await setPeriodStatus('soft_closed');
    const error = await httpErrorOf(
      decide(pending.approvalRequestId!, U.finance1, 'finance', 'approve'),
    );
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('PERIOD_CLOSED');
    expect(await service.get(pending.id)).toMatchObject({ status: 'pending_approval' });
    expect(
      await read((tx) =>
        tx
          .select()
          .from(postingEvents)
          .where(
            and(
              eq(postingEvents.sourceType, 'manual_journal'),
              eq(postingEvents.sourceId, pending.id),
            ),
          ),
      ),
    ).toHaveLength(0);
  });
});

describe('reversals', () => {
  async function postedJournal() {
    const pending = await oneOpenJournal({ accountingDate: DATE });
    await decide(pending.approvalRequestId!, U.finance1, 'finance', 'approve');
    await h.postAll(w);
    return service.get(pending.id);
  }

  it('I13 reverses a posted journal with swapped sides and nets both ledger journals to zero', async () => {
    const original = await postedJournal();
    as(U.accountant, 'accountant');
    const reversal = await service.reverse(
      original.id,
      {
        expectedVersion: original.version,
        accountingDate: DATE,
        reason: 'Wrong account',
      },
      key(),
    );
    expect(reversal).toMatchObject({
      status: 'pending_approval',
      reversesManualJournalId: original.id,
      memo: `Reversal of ${original.number}: Wrong account`,
    });
    expect(reversal.lines.map((entry) => entry.side)).toEqual(['credit', 'debit']);
    expect((await service.get(original.id)).reversedByManualJournalId).toBe(reversal.id);
    await decide(reversal.approvalRequestId!, U.finance2, 'finance', 'approve');
    expect(await service.get(original.id)).toMatchObject({ status: 'reversed' });
    await h.postAll(w);
    const rows = await read((tx) =>
      tx
        .select({
          glAccountId: journalLines.glAccountId,
          debitNpr: journalLines.debitNpr,
          creditNpr: journalLines.creditNpr,
        })
        .from(journalLines)
        .innerJoin(journals, eq(journals.id, journalLines.journalId))
        .where(
          and(
            eq(journals.tenantId, w.scope.tenantId),
            eq(journals.sourceType, 'manual_journal'),
            sql`${journals.sourceId} IN (${original.id}, ${reversal.id})`,
          ),
        ),
    );
    const netByAccount = new Map<string, number>();
    for (const row of rows)
      netByAccount.set(
        row.glAccountId,
        (netByAccount.get(row.glAccountId) ?? 0) + Number(row.debitNpr) - Number(row.creditNpr),
      );
    expect([...netByAccount.values()]).toEqual([0, 0]);
    const second = await httpErrorOf(
      service.reverse(
        original.id,
        {
          expectedVersion: (await service.get(original.id)).version,
          accountingDate: DATE,
          reason: 'Again',
        },
        key(),
      ),
    );
    expect(second.getStatus()).toBe(409);
    expect(codeOf(second)).toBe('manual_journal_already_reversed');
  });

  it('I14 allows another reversal after the first one is rejected', async () => {
    const original = await postedJournal();
    as(U.accountant, 'accountant');
    const first = await service.reverse(
      original.id,
      { expectedVersion: original.version, accountingDate: DATE, reason: 'Wrong account' },
      key(),
    );
    await decide(first.approvalRequestId!, U.finance1, 'finance', 'reject');
    expect(await service.get(first.id)).toMatchObject({
      status: 'rejected',
      reversesManualJournalId: null,
    });
    expect(await service.get(original.id)).toMatchObject({
      status: 'posted',
      reversedByManualJournalId: null,
    });
    as(U.accountant, 'accountant');
    const second = await service.reverse(
      original.id,
      { expectedVersion: original.version, accountingDate: DATE, reason: 'Try again' },
      key(),
    );
    expect(second).toMatchObject({
      status: 'pending_approval',
      reversesManualJournalId: original.id,
    });
  });

  it('I19 refuses to reverse a draft or to date the reversal before its original', async () => {
    const draftJournal = await draft();
    const notPosted = await httpErrorOf(
      service.reverse(
        draftJournal.id,
        {
          expectedVersion: draftJournal.version,
          accountingDate: DATE,
          reason: 'Not posted',
        },
        key(),
      ),
    );
    expect(notPosted.getStatus()).toBe(409);
    expect(codeOf(notPosted)).toBe('invalid_transition');
    const posted = await postedJournal();
    as(U.accountant, 'accountant');
    const before = await httpErrorOf(
      service.reverse(
        posted.id,
        {
          expectedVersion: posted.version,
          accountingDate: '2026-11-08',
          reason: 'Earlier date',
        },
        key(),
      ),
    );
    expect(before.getStatus()).toBe(400);
  });
});

describe('close check and list', () => {
  it('I16 counts only approval-pending journals whose dates fall in the period', async () => {
    await exec(async (tx) => {
      await tx
        .update(fiscalPeriods)
        .set({ startDate: '2027-03-01', endDate: '2027-03-31' })
        .where(eq(fiscalPeriods.id, periodId));
      await tx
        .update(fiscalPeriods)
        .set({ startDate: '2027-04-01', endDate: '2027-04-13' })
        .where(eq(fiscalPeriods.id, periodIdLater));
    });
    const first = await oneOpenJournal({ accountingDate: '2027-03-12' });
    const second = await oneOpenJournal({ accountingDate: '2027-03-13' });
    const outside = await oneOpenJournal({ accountingDate: '2027-04-05' });
    const posted = await oneOpenJournal({ accountingDate: '2027-03-14' });
    await decide(posted.approvalRequestId!, U.finance1, 'finance', 'approve');
    const check = pendingManualJournalsCheck(service);
    const result = await withTx(h.db, w.scope, systemActor('close-check-test'), (tx) =>
      check.run(tx, w.scope, { id: periodId, startDate: '2027-03-01', endDate: '2027-03-31' }),
    );
    expect(result).toMatchObject({
      ok: false,
      blockers: 2,
      link: '/accounting/manual-journals?status=pending_approval',
    });
    await decide(first.approvalRequestId!, U.finance1, 'finance', 'approve');
    await decide(second.approvalRequestId!, U.finance1, 'finance', 'approve');
    const clear = await withTx(h.db, w.scope, systemActor('close-check-test'), (tx) =>
      check.run(tx, w.scope, { id: periodId, startDate: '2027-03-01', endDate: '2027-03-31' }),
    );
    expect(clear).toMatchObject({ ok: true, blockers: 0 });
    expect((await service.get(outside.id)).status).toBe('pending_approval');
  });

  it('I20 filters by status and kind, orders newest first, counts rows, and permits read-only access', async () => {
    const first = await draft(undefined, { accountingDate: '2026-11-15', kind: 'adjustment' });
    const second = await draft(undefined, { accountingDate: '2026-11-16', kind: 'accrual' });
    const third = await draft(undefined, { accountingDate: '2026-11-17', kind: 'adjustment' });
    const filtered = await service.list({
      status: 'draft',
      kind: 'adjustment',
      limit: 100,
      offset: 0,
    });
    const selected = filtered.rows.filter((row) =>
      [first.id, second.id, third.id].includes(row.id),
    );
    expect(selected.map((row) => row.id)).toEqual([third.id, first.id]);
    expect(selected.every((row) => row.status === 'draft' && row.kind === 'adjustment')).toBe(true);
    expect(filtered.total).toBeGreaterThanOrEqual(2);
    current.grants = new Map([['gl.journal.read', 'all']]);
    expect((await service.get(first.id)).id).toBe(first.id);
    expect((await service.list({ limit: 100, offset: 0 })).rows.map((row) => row.id)).toContain(
      first.id,
    );
  });
});
