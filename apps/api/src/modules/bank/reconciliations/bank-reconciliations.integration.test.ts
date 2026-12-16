// Real Postgres integration tests for P7 F19. The fixture writes journals and statement imports directly,
// while the reconciliation and approval flows use their real services and tenant-scoped transactions.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
  type StartBankReconciliationBody,
} from '@bos/contracts';
import {
  bankStatementLines,
  bankStatements,
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
  documents,
  employees,
  fiscalPeriods,
  fiscalYears,
  glAccountLinks,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  payoutBatches,
  payoutLines,
  payouts,
  postingEvents,
  scoped,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import { tenantScopedPool, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { ApprovalsService } from '../../approvals/requests.service';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { BANK_RECONCILIATION_WORKFLOW_SPEC } from './bank-reconciliation.rules';
import { BankReconciliationReader } from './bank-reconciliation.reader';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';
import { BankReconciliationsModule } from './bank-reconciliations.module';
import { BankReconciliationsService } from './bank-reconciliations.service';
import { BankReconciliationSubject } from './bank-reconciliation.subject';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type Person = { userId: string; principal: Principal };
type PersonName = 'accountant1' | 'finance1' | 'finance2' | 'founder';

interface World {
  scope: TxScope;
  idpOrgId: string;
  people: Record<PersonName, Person>;
  accounts: { main: string; payroll: string };
  gl: { main: string; payroll: string; contra: string };
  caller: BankReconciliationsCaller;
  service: BankReconciliationsService;
  approvals: ApprovalsService;
  closeChecks: CloseCheckRegistry;
  notify: {
    notifyUser: ReturnType<typeof vi.fn>;
    notifyRole: ReturnType<typeof vi.fn>;
    nudge: ReturnType<typeof vi.fn>;
  };
  financeUsers: string[];
  statements: Map<string, string>;
  statementLineNo: Map<string, number>;
}

let testDb: TestDatabase;
let rawAppPool: Pool;
let ownerPool: Pool;
let db: Db;
const current: { scope: TxScope; actor: Actor; principal: Principal | undefined } = {
  scope: { tenantId: '', organizationId: '' },
  actor: { kind: 'user', id: '', correlationId: 'f19-bank-reconciliation-test' },
  principal: undefined,
};

function principalFor(
  scope: TxScope,
  idpOrgId: string,
  userId: string,
  role: RoleKey,
  extras: Permission[] = [],
): Principal {
  const grants = new Map(
    Object.entries(DEFAULT_ROLE_PERMISSIONS[role]).filter(
      (entry): entry is [Permission, Scope] => entry[1] !== undefined,
    ),
  );
  for (const permission of extras) grants.set(permission, 'all');
  return {
    userId,
    zitadelUserId: `f19-${userId}`,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants,
  };
}

function asUser<T>(w: World, who: Person, fn: () => Promise<T>): Promise<T> {
  const p = who.principal;
  current.scope = w.scope;
  current.actor = { kind: 'user', id: p.userId, correlationId: `f19-${randomUUID()}` };
  current.principal = p;
  return runWithRequestStore(`f19-${randomUUID()}`, () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

async function seedWorkflow(w: Pick<World, 'scope'>): Promise<void> {
  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [w.scope.tenantId]);
    await client.query("SELECT set_config('bos.organization_id', $1, true)", [
      w.scope.organizationId,
    ]);
    await client.query("SELECT set_config('bos.actor_kind', 'system', true)");
    await client.query("SELECT set_config('bos.actor_id', 'f19-workflow-fixture', true)");
    await client.query("SELECT set_config('bos.correlation_id', $1, true)", [randomUUID()]);
    const definition = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'bank_reconciliation', 'Bank reconciliation approval', 'bank_reconciliation')
       RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId],
    );
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        definition.rows[0]!.id,
        JSON.stringify(BANK_RECONCILIATION_WORKFLOW_SPEC),
      ],
    );
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [version.rows[0]!.id, definition.rows[0]!.id],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function world(
  options: { onlyFinance1?: boolean; registerModule?: boolean } = {},
): Promise<World> {
  const tenant = await createTenantWithEntity(rawAppPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const roleFor: Record<PersonName, RoleKey> = {
    accountant1: 'accountant',
    finance1: 'finance',
    finance2: 'finance',
    founder: 'founder',
  };
  const users = {} as Record<PersonName, Person>;
  for (const name of Object.keys(roleFor) as PersonName[]) {
    const role = roleFor[name];
    const created = await createStaffUser(rawAppPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [role],
    });
    const extras: Permission[] = ['bank.reconcile'];
    if (name === 'founder') extras.push('payroll.payout.read');
    users[name] = {
      userId: created.userId,
      principal: principalFor(scope, tenant.idpOrgId, created.userId, role, extras),
    };
  }
  const main = await createCompanyBankAccount(rawAppPool, {
    ...scope,
    name: 'Main',
    bankName: 'Test Bank',
    last4: '1901',
    currency: 'NPR',
  });
  const payroll = await createCompanyBankAccount(rawAppPool, {
    ...scope,
    name: 'Payroll',
    bankName: 'Test Bank',
    last4: '1902',
    currency: 'NPR',
  });
  const w = {
    scope,
    idpOrgId: tenant.idpOrgId,
    people: users,
    accounts: { main: main.id, payroll: payroll.id },
    gl: { main: '', payroll: '', contra: '' },
    caller: undefined as unknown as BankReconciliationsCaller,
    service: undefined as unknown as BankReconciliationsService,
    approvals: undefined as unknown as ApprovalsService,
    closeChecks: new CloseCheckRegistry(),
    notify: {
      notifyUser: vi.fn().mockResolvedValue(undefined),
      notifyRole: vi.fn().mockResolvedValue(undefined),
      nudge: vi.fn().mockResolvedValue(undefined),
    },
    financeUsers: options.onlyFinance1
      ? [users.finance1.userId]
      : [users.finance1.userId, users.finance2.userId],
    statements: new Map<string, string>(),
    statementLineNo: new Map<string, number>(),
  } satisfies World;
  await withTx(db, scope, systemActor('f19-world-fixture'), async (tx) => {
    await tx.insert(glBooks).values({ ...scope, currentGeneration: 1, state: 'trial' });
  });
  const glIds = await Promise.all(
    ['Main bank', 'Payroll bank', 'Contra'].map((label) => addGlAccount(w, label)),
  );
  w.gl.main = glIds[0]!;
  w.gl.payroll = glIds[1]!;
  w.gl.contra = glIds[2]!;
  await linkBankAccount(w, main.id, w.gl.main);
  await linkBankAccount(w, payroll.id, w.gl.payroll);
  await markPayrollAccount(w, payroll.id);
  await seedWorkflow(w);

  const caller = {
    current: () => {
      if (current.principal === undefined) throw new Error('asUser() must bind a principal');
      return { scope: current.scope, actor: current.actor, principal: current.principal };
    },
  };
  w.caller = caller;
  const audit = new AuditService(db);
  const approvalNotify = {
    notifyUser: w.notify.notifyUser,
    notifyRole: w.notify.notifyRole,
  };
  const usersDirectory = {
    userIdsWithRole: (_scope: TxScope, role: RoleKey) =>
      Promise.resolve(
        role === 'finance' ? w.financeUsers : role === 'founder' ? [users.founder.userId] : [],
      ),
    emailOf: () => Promise.resolve(null),
  } as unknown as UserDirectory;
  w.approvals = new ApprovalsService(
    db,
    audit,
    approvalNotify,
    usersDirectory,
    caller,
    () => new Date('2026-12-01T00:00:00.000Z'),
  );
  const reader = new BankReconciliationReader();
  w.service = new BankReconciliationsService(
    db,
    w.caller,
    audit,
    w.notify as never,
    w.approvals,
    reader,
  );
  if (options.registerModule) {
    new BankReconciliationsModule(w.approvals, w.service, w.closeChecks).onModuleInit();
  } else {
    w.approvals.registerSubject(new BankReconciliationSubject(w.service));
  }
  return w;
}

async function addGlAccount(w: World, label: string): Promise<string> {
  return withTx(db, w.scope, systemActor('f19-gl-fixture'), async (tx) => {
    const [row] = await tx
      .insert(glAccounts)
      .values({
        ...w.scope,
        code: `F19-${randomUUID().slice(0, 10)}`,
        name: label,
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2020-01-01',
      })
      .returning({ id: glAccounts.id });
    return row!.id;
  });
}

async function linkBankAccount(w: World, accountId: string, glAccountId: string): Promise<void> {
  await withTx(db, w.scope, systemActor('f19-gl-link-fixture'), (tx) =>
    tx.insert(glAccountLinks).values({
      ...w.scope,
      ownerType: 'company_bank_account',
      ownerId: accountId,
      purpose: 'bank',
      glAccountId,
    }),
  );
}

async function markPayrollAccount(w: World, accountId: string): Promise<void> {
  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [w.scope.tenantId]);
    await client.query("SELECT set_config('bos.organization_id', $1, true)", [
      w.scope.organizationId,
    ]);
    await client.query("SELECT set_config('bos.actor_kind', 'user', true)");
    await client.query("SELECT set_config('bos.actor_id', $1, true)", [w.people.founder.userId]);
    await client.query("SELECT set_config('bos.correlation_id', $1, true)", [randomUUID()]);
    await client.query(
      `UPDATE app.company_bank_accounts
          SET is_payroll_account = true, payroll_marked_by = $1, payroll_marked_at = now()
        WHERE tenant_id = $2 AND organization_id = $3 AND id = $4`,
      [w.people.founder.userId, w.scope.tenantId, w.scope.organizationId, accountId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function bookLine(
  w: World,
  accountId: string,
  input: {
    date: string;
    debit?: string;
    credit?: string;
    sourceType?: string;
    sourceId?: string;
    sourceNumber?: string;
  },
): Promise<string> {
  const sourceId = input.sourceId ?? randomUUID();
  const amount = input.debit ?? input.credit;
  if (amount === undefined) throw new Error('bookLine needs a debit or credit');
  return withTx(db, w.scope, systemActor('f19-book-line-fixture'), async (tx) => {
    const [event] = await tx
      .insert(postingEvents)
      .values({
        ...w.scope,
        sourceType: input.sourceType ?? 'bank_entry',
        sourceId,
        event: `f19_bank_line_${randomUUID()}`,
        payload: {},
      })
      .returning({ id: postingEvents.id });
    const [journal] = await tx
      .insert(journals)
      .values({
        ...w.scope,
        generation: 1,
        postingEventId: event!.id,
        accountingDate: input.date,
        documentDate: input.date,
        journalType: 'manual',
        sourceType: input.sourceType ?? 'bank_entry',
        sourceId,
        sourceNumber: input.sourceNumber ?? `F19-${sourceId.slice(0, 8)}`,
        memo: 'F19 reconciliation fixture',
        totalNpr: amount,
      })
      .returning({ id: journals.id });
    const [bankLine] = await tx
      .insert(journalLines)
      .values([
        {
          ...w.scope,
          journalId: journal!.id,
          lineNo: 1,
          glAccountId: accountId === w.accounts.main ? w.gl.main : w.gl.payroll,
          debitNpr: input.debit ?? '0.00',
          creditNpr: input.credit ?? '0.00',
          currency: 'NPR',
          amount,
          fxRate: '1',
          accountingDate: input.date,
          generation: 1,
          memo: null,
        },
        {
          ...w.scope,
          journalId: journal!.id,
          lineNo: 2,
          glAccountId: w.gl.contra,
          debitNpr: input.credit ?? '0.00',
          creditNpr: input.debit ?? '0.00',
          currency: 'NPR',
          amount,
          fxRate: '1',
          accountingDate: input.date,
          generation: 1,
          memo: null,
        },
      ])
      .returning({ id: journalLines.id });
    return bankLine!.id;
  });
}

async function salaryBatchBookLines(
  w: World,
  accountId: string,
  amounts: readonly string[],
): Promise<{ batchId: string; batchNumber: string; journalLineIds: string[] }> {
  const batchId = randomUUID();
  const batchNumber = 'PB-2083-00001';
  const paidOn = '2026-08-10';
  const confirmedAt = new Date('2026-08-11T00:00:00.000Z');
  const payoutIds = amounts.map(() => randomUUID());
  const employeeIds = amounts.map(() => randomUUID());
  const totalAmount = amounts.reduce((total, amount) => total + Number(amount), 0).toFixed(2);

  await withTx(db, w.scope, systemActor('f19-salary-batch-fixture'), async (tx) => {
    await tx.insert(employees).values(
      employeeIds.map((id, index) => ({
        ...w.scope,
        id,
        employeeNo: `F19-${id.slice(0, 8)}`,
        legalName: `Salary Employee ${index + 1}`,
        status: 'active' as const,
      })),
    );
    await tx.insert(payoutBatches).values({
      ...w.scope,
      id: batchId,
      number: batchNumber,
      seq: 1,
      fiscalYear: '2083/84',
      fromBankAccountId: accountId,
      currency: 'NPR',
      status: 'confirmed',
      containsSalary: true,
      totalAmount,
      confirmedBy: w.people.finance1.userId,
      confirmedAt,
      createdBy: w.people.accountant1.userId,
    });
    await tx.insert(payouts).values(
      amounts.map((amount, index) => ({
        ...w.scope,
        id: payoutIds[index]!,
        payeeKind: 'employee' as const,
        employeeId: employeeIds[index]!,
        direction: 'pay' as const,
        method: 'bank_transfer' as const,
        fromBankAccountId: accountId,
        currency: 'NPR' as const,
        amount,
        paidOn,
        status: 'recorded' as const,
        recordedBy: w.people.accountant1.userId,
        batchId,
      })),
    );
    await tx.insert(payoutLines).values(
      amounts.map((amount, index) => ({
        ...w.scope,
        payoutId: payoutIds[index]!,
        lineNo: 1,
        sourceKind: 'advance' as const,
        amount,
      })),
    );
    for (const [index, payoutId] of payoutIds.entries()) {
      await tx
        .update(payouts)
        .set({
          number: `PV-2083-${String(index + 1).padStart(5, '0')}`,
          seq: index + 1,
          fiscalYear: '2083/84',
          status: 'confirmed',
          confirmedBy: w.people.finance1.userId,
          confirmedAt,
          fxRate: '1.000000',
          amountNpr: amounts[index]!,
        })
        .where(scoped(w.scope).where(payouts, eq(payouts.id, payoutId)));
    }
  });

  const journalLineIds = await Promise.all(
    amounts.map((amount, index) =>
      bookLine(w, accountId, {
        date: paidOn,
        credit: amount,
        sourceType: 'employee_payout',
        sourceId: payoutIds[index]!,
      }),
    ),
  );

  return { batchId, batchNumber, journalLineIds };
}

async function statementLine(
  w: World,
  accountId: string,
  input: { date: string; debit?: string; credit?: string; reference?: string; description: string },
): Promise<string> {
  let statementId = w.statements.get(accountId);
  const isNew = !w.statements.has(accountId);
  const lineNo = (w.statementLineNo.get(accountId) ?? 0) + 1;
  const lineId = await withTx(
    db,
    w.scope,
    systemActor('f19-statement-line-fixture'),
    async (tx) => {
      if (isNew) {
        const [document] = await tx
          .insert(documents)
          .values({
            ...w.scope,
            ownerType: 'bank_statement',
            ownerId: accountId,
            createdBy: w.people.accountant1.userId,
          })
          .returning({ id: documents.id });
        const [statement] = await tx
          .insert(bankStatements)
          .values({
            ...w.scope,
            bankAccountId: accountId,
            fromDate: '2026-01-01',
            toDate: '2026-12-31',
            documentId: document!.id,
            fileName: 'f19-fixture.csv',
            status: 'imported',
            createdBy: w.people.accountant1.userId,
            importedBy: w.people.accountant1.userId,
            importedAt: new Date('2026-12-01T00:00:00.000Z'),
            version: 1,
          })
          .returning({ id: bankStatements.id });
        statementId = statement!.id;
        w.statements.set(accountId, statementId);
      }
      const [row] = await tx
        .insert(bankStatementLines)
        .values({
          ...w.scope,
          statementId: statementId!,
          bankAccountId: accountId,
          lineNo,
          txnDate: input.date,
          description: input.description,
          reference: input.reference,
          debit: input.debit ?? '0.00',
          credit: input.credit ?? '0.00',
          dedupeHash: randomUUID(),
        })
        .returning({ id: bankStatementLines.id });
      return row!.id;
    },
  );
  w.statementLineNo.set(accountId, lineNo);
  return lineId;
}

function startBody(
  bankAccountId: string,
  asOfDate: string,
  statementBalance: string,
): StartBankReconciliationBody {
  return { bankAccountId, asOfDate, statementBalance };
}

async function auditCount(w: World, entityId: string, action: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = $3',
    [w.scope.tenantId, entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function startScenario(w: World) {
  const plusThousand = await bookLine(w, w.accounts.main, {
    date: '2026-08-01',
    debit: '1000.00',
  });
  const minusTwoHundred = await bookLine(w, w.accounts.main, {
    date: '2026-08-05',
    credit: '200.00',
  });
  const afterDateBook = await bookLine(w, w.accounts.main, {
    date: '2026-08-20',
    debit: '50.00',
  });
  const stPlusThousand = await statementLine(w, w.accounts.main, {
    date: '2026-08-01',
    credit: '1000.00',
    description: 'Deposit',
  });
  const stMinusTwoHundred = await statementLine(w, w.accounts.main, {
    date: '2026-08-05',
    debit: '200.00',
    description: 'Withdrawal',
  });
  await statementLine(w, w.accounts.main, {
    date: '2026-08-20',
    credit: '50.00',
    description: 'Late deposit',
  });
  return { plusThousand, minusTwoHundred, afterDateBook, stPlusThousand, stMinusTwoHundred };
}

async function startReconciliation(
  w: World,
  accountId: string,
  statementBalance: string,
  who: Person,
  asOfDate = '2026-08-15',
) {
  return asUser(w, who, () =>
    w.service.start(startBody(accountId, asOfDate, statementBalance), randomUUID()),
  );
}

async function approveWithFinance2(w: World, reconciliationId: string): Promise<void> {
  await approveWith(w, reconciliationId, w.people.finance1, w.people.finance2);
}

async function approveWith(
  w: World,
  reconciliationId: string,
  preparer: Person,
  approver: Person,
): Promise<void> {
  const detail = await asUser(w, preparer, () => w.service.get(reconciliationId));
  const submitted = await asUser(w, preparer, () =>
    w.service.submit(reconciliationId, { expectedVersion: detail.version }, randomUUID()),
  );
  if (!submitted.approvalRequestId) throw new Error('submit did not create an approval request');
  await asUser(w, approver, () =>
    w.approvals.act(
      submitted.approvalRequestId!,
      { action: 'approve', expectedVersion: 1 },
      randomUUID(),
    ),
  );
}

async function bankReconciliationCloseCheckResult(
  w: World,
  period: { id: string; startDate: string; endDate: string },
) {
  const results = await withTx(db, w.scope, systemActor('f19-close-check-test'), (tx) =>
    w.closeChecks.runAll(tx, w.scope, period),
  );
  return results.find((result) => result.key === 'bank_reconciliations');
}

async function submitWithOneMatch(
  w: World,
  reconciliationId: string,
  statementLineId: string,
  journalLineId: string,
) {
  const detail = await asUser(w, w.people.finance1, () => w.service.get(reconciliationId));
  const matched = await asUser(w, w.people.finance1, () =>
    w.service.match(
      reconciliationId,
      {
        statementLineIds: [statementLineId],
        journalLineIds: [journalLineId],
        expectedVersion: detail.version,
      },
      randomUUID(),
    ),
  );
  return asUser(w, w.people.finance1, () =>
    w.service.submit(reconciliationId, { expectedVersion: matched.version }, randomUUID()),
  );
}

async function rawReconciliation(w: World, id: string) {
  const result = await ownerPool.query<{
    status: string;
    approval_request_id: string | null;
    approved_at: Date | null;
    reopen_reason: string | null;
    snapshot: Record<string, unknown> | null;
    version: number;
  }>(
    `SELECT status, approval_request_id, approved_at, reopen_reason, snapshot, version
       FROM app.bank_reconciliations WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
    [w.scope.tenantId, w.scope.organizationId, id],
  );
  return result.rows[0];
}

async function approvalRequestCount(w: World, documentId: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM app.approval_requests
      WHERE tenant_id = $1 AND organization_id = $2
        AND document_type = 'bank_reconciliation' AND document_id = $3`,
    [w.scope.tenantId, w.scope.organizationId, documentId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function seedHardClosedPeriod(w: World): Promise<string> {
  const periodName = 'F19 hard-closed August';
  const closedAt = new Date('2026-12-16T00:00:00.000Z');
  await withTx(db, w.scope, systemActor('f19-hard-closed-period-fixture'), async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...w.scope,
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2027-07-16',
      })
      .returning({ id: fiscalYears.id });
    if (year === undefined) throw new Error('seedHardClosedPeriod: fiscal year was not inserted');
    await tx.insert(fiscalPeriods).values({
      ...w.scope,
      fiscalYearId: year.id,
      periodNo: 1,
      bsYear: 2083,
      bsMonth: 4,
      name: periodName,
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      status: 'hard_closed',
      softClosedAt: closedAt,
      softClosedBy: w.people.finance1.userId,
      hardClosedAt: closedAt,
      hardClosedBy: w.people.finance1.userId,
    });
  });
  return periodName;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  rawAppPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: tenantScopedPool(rawAppPool) });
});

afterAll(async () => {
  await rawAppPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('start', () => {
  it('S1 starts with the book balance up to the date and audits it', async () => {
    const w = await world();
    await startScenario(w);

    const started = await asUser(w, w.people.accountant1, () =>
      w.service.start(startBody(w.accounts.main, '2026-08-15', '800.00'), randomUUID()),
    );

    expect(started).toMatchObject({
      bankAccountId: w.accounts.main,
      asOfDate: '2026-08-15',
      statementBalance: '800.00',
      bookBalance: '800.00',
      status: 'in_progress',
      preparedBy: w.people.accountant1.userId,
    });
    expect(await auditCount(w, started.id, 'bank.reconciliation.started')).toBe(1);
  });

  it('S2 refuses a second open reconciliation and a date on or before the last approved one', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const first = await asUser(w, w.people.finance1, () =>
      w.service.start(startBody(w.accounts.main, '2026-08-15', '800.00'), randomUUID()),
    );

    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.start(startBody(w.accounts.main, '2026-08-15', '800.00'), randomUUID()),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RECONCILIATION_OPEN_EXISTS', details: { reconciliationId: first.id } },
    });

    const open = await asUser(w, w.people.finance1, () => w.service.get(first.id));
    await asUser(w, w.people.finance1, () =>
      w.service.match(
        first.id,
        {
          statementLineIds: [lines.stPlusThousand],
          journalLineIds: [lines.plusThousand],
          expectedVersion: open.version,
        },
        randomUUID(),
      ),
    );
    await approveWithFinance2(w, first.id);

    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.start(startBody(w.accounts.main, '2026-08-15', '800.00'), randomUUID()),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RECONCILIATION_DATE_BEFORE_LAST' },
    });
    const next = await asUser(w, w.people.accountant1, () =>
      w.service.start(startBody(w.accounts.main, '2026-08-31', '800.00'), randomUUID()),
    );
    expect(next).toMatchObject({ asOfDate: '2026-08-31', status: 'in_progress' });
    expect(lines.minusTwoHundred).toBeTruthy();
  });
});

describe('match, unmatch and exclude', () => {
  it('S3 matches equal amounts, refuses unequal ones and lines already taken', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const unmatchedUnequalLine = await statementLine(w, w.accounts.main, {
      date: '2026-08-10',
      debit: '150.00',
      description: 'Service charge',
    });
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.accountant1);
    const first = await asUser(w, w.people.accountant1, () =>
      w.service.match(
        started.id,
        {
          statementLineIds: [lines.stPlusThousand],
          journalLineIds: [lines.plusThousand],
          expectedVersion: started.version,
        },
        randomUUID(),
      ),
    );

    expect(first.groups).toHaveLength(1);
    expect(first.version).toBe(started.version + 1);
    expect(first.statementLines.find((line) => line.id === lines.stPlusThousand)?.matchState).toBe(
      'matched',
    );
    expect(await auditCount(w, started.id, 'bank.reconciliation.matched')).toBe(1);
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [unmatchedUnequalLine],
            journalLineIds: [lines.minusTwoHundred],
            expectedVersion: first.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'MATCH_AMOUNT_MISMATCH',
        details: { statementTotal: '-150.00', bookTotal: '-200.00' },
      },
    });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [lines.stPlusThousand],
            journalLineIds: [lines.plusThousand],
            expectedVersion: first.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'MATCH_ITEM_TAKEN' } });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [lines.stMinusTwoHundred],
            journalLineIds: [lines.afterDateBook],
            expectedVersion: first.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'MATCH_ITEM_TAKEN' } });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [lines.stMinusTwoHundred],
            journalLineIds: [lines.minusTwoHundred],
            expectedVersion: started.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
  });

  it('S4 counts timing items in the difference and suggests their equal matches', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.accountant1);
    const detail = await asUser(w, w.people.accountant1, () => w.service.get(started.id));

    expect(detail.difference).toBe('0.00');
    expect(detail.suggestions).toEqual(
      expect.arrayContaining([
        {
          statementLineId: lines.stPlusThousand,
          journalLineIds: [lines.plusThousand],
          reason: 'amount_date',
        },
        {
          statementLineId: lines.stMinusTwoHundred,
          journalLineIds: [lines.minusTwoHundred],
          reason: 'amount_date',
        },
      ]),
    );

    const payrollBookIn = await bookLine(w, w.accounts.payroll, {
      date: '2026-08-01',
      debit: '1000.00',
    });
    const payrollBookOut = await bookLine(w, w.accounts.payroll, {
      date: '2026-08-05',
      credit: '200.00',
    });
    await statementLine(w, w.accounts.payroll, {
      date: '2026-08-01',
      credit: '1000.00',
      description: 'Payroll deposit',
    });
    await statementLine(w, w.accounts.payroll, {
      date: '2026-08-05',
      debit: '200.00',
      description: 'Payroll withdrawal',
    });
    expect(payrollBookIn).toBeTruthy();
    expect(payrollBookOut).toBeTruthy();
    const otherAccount = await startReconciliation(
      w,
      w.accounts.payroll,
      '790.00',
      w.people.founder,
    );
    const otherDetail = await asUser(w, w.people.founder, () => w.service.get(otherAccount.id));
    expect(otherDetail.difference).toBe('-10.00');
  });

  it('S5 unmatches a group and keeps its items', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.accountant1);
    const matched = await asUser(w, w.people.accountant1, () =>
      w.service.match(
        started.id,
        {
          statementLineIds: [lines.stPlusThousand],
          journalLineIds: [lines.plusThousand],
          expectedVersion: started.version,
        },
        randomUUID(),
      ),
    );
    const group = matched.groups[0]!;
    const unmatched = await asUser(w, w.people.accountant1, () =>
      w.service.unmatch(
        started.id,
        { groupId: group.id, expectedVersion: matched.version },
        randomUUID(),
      ),
    );

    expect(
      unmatched.statementLines.find((line) => line.id === lines.stPlusThousand)?.matchState,
    ).toBe('unmatched');
    const groupRow = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.bank_match_groups WHERE id = $1',
      [group.id],
    );
    const itemRows = await ownerPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM app.bank_match_items WHERE group_id = $1',
      [group.id],
    );
    expect(groupRow.rows[0]?.status).toBe('unmatched');
    expect(itemRows.rows[0]?.count).toBe('2');
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.unmatch(
          started.id,
          { groupId: group.id, expectedVersion: unmatched.version },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('S6 excludes a statement line with its reason and keeps it in the difference', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const statementLineId = await statementLine(w, w.accounts.main, {
      date: '2026-08-12',
      debit: '10.00',
      description: 'Reversal pending',
    });
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.accountant1);
    const before = await asUser(w, w.people.accountant1, () => w.service.get(started.id));
    const excluded = await asUser(w, w.people.accountant1, () =>
      w.service.exclude(
        started.id,
        {
          expectedVersion: started.version,
          statementLineId,
          reason: 'Bank error, reversed next day',
        },
        randomUUID(),
      ),
    );

    const line = excluded.statementLines.find((candidate) => candidate.id === statementLineId);
    expect(line).toMatchObject({
      matchState: 'excluded',
      excludedReason: 'Bank error, reversed next day',
    });
    expect(excluded.difference).toBe(before.difference);
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [statementLineId],
            journalLineIds: [lines.plusThousand],
            expectedVersion: excluded.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'MATCH_ITEM_TAKEN' } });
  });
});

describe('submit and approve', () => {
  it('S7 refuses submit while the difference is not zero', async () => {
    const w = await world();
    await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '790.00', w.people.finance1);

    await expect(
      asUser(w, w.people.finance1, () =>
        w.service.submit(started.id, { expectedVersion: started.version }, randomUUID()),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RECONCILIATION_NOT_BALANCED', details: { difference: '-10.00' } },
    });
    expect((await rawReconciliation(w, started.id))?.status).toBe('in_progress');
    expect(await approvalRequestCount(w, started.id)).toBe(0);
  });

  it('S8 submits a balanced reconciliation with counts only in the approval request', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.finance1);
    const submitted = await submitWithOneMatch(
      w,
      started.id,
      lines.stPlusThousand,
      lines.plusThousand,
    );

    expect(submitted).toMatchObject({ status: 'pending_approval' });
    expect(submitted.approvalRequestId).toBeTruthy();
    const request = await ownerPool.query<{ snapshot: Record<string, unknown> }>(
      'SELECT snapshot FROM app.approval_requests WHERE id = $1',
      [submitted.approvalRequestId],
    );
    const snapshot = request.rows[0]?.snapshot;
    expect(snapshot).toMatchObject({ timingStatementLines: 1, timingBookLines: 1 });
    expect(JSON.stringify(snapshot)).not.toContain('Withdrawal');
    expect(await auditCount(w, started.id, 'bank.reconciliation.submitted')).toBe(1);
    await expect(
      asUser(w, w.people.finance1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [lines.stMinusTwoHundred],
            journalLineIds: [lines.minusTwoHundred],
            expectedVersion: submitted.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'invalid_transition' } });
  });

  it('S9 prevents the preparer from approving and freezes the second Finance approver in the snapshot', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.finance1);
    const submitted = await submitWithOneMatch(
      w,
      started.id,
      lines.stPlusThousand,
      lines.plusThousand,
    );
    const requestId = submitted.approvalRequestId!;

    await expect(
      asUser(w, w.people.finance1, () =>
        w.approvals.act(requestId, { action: 'approve', expectedVersion: 1 }, randomUUID()),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await asUser(w, w.people.finance2, () =>
      w.approvals.act(requestId, { action: 'approve', expectedVersion: 1 }, randomUUID()),
    );

    const row = await rawReconciliation(w, started.id);
    expect(row).toMatchObject({ status: 'approved' });
    expect(row?.approved_at).toBeInstanceOf(Date);
    expect(row?.snapshot).toMatchObject({
      groups: [expect.objectContaining({ statementLineIds: [lines.stPlusThousand] })],
      timingStatementLineIds: [lines.stMinusTwoHundred],
      approvedBy: w.people.finance2.userId,
    });
    expect(await auditCount(w, started.id, 'bank.reconciliation.approved')).toBe(1);
    expect(w.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: w.people.finance1.userId,
        title: 'Bank reconciliation approved',
      }),
    );
  });

  it('S10 excludes approved matches from the next reconciliation and retains earlier timing items', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const first = await startReconciliation(w, w.accounts.main, '800.00', w.people.finance1);
    const submitted = await submitWithOneMatch(
      w,
      first.id,
      lines.stPlusThousand,
      lines.plusThousand,
    );
    await asUser(w, w.people.finance2, () =>
      w.approvals.act(
        submitted.approvalRequestId!,
        { action: 'approve', expectedVersion: 1 },
        randomUUID(),
      ),
    );

    const next = await startReconciliation(
      w,
      w.accounts.main,
      '850.00',
      w.people.accountant1,
      '2026-08-31',
    );
    expect(next.statementLines.map((line) => line.id)).not.toContain(lines.stPlusThousand);
    expect(next.bookLines.map((line) => line.journalLineId)).not.toContain(lines.plusThousand);
    expect(next.statementLines.map((line) => line.id)).toContain(lines.stMinusTwoHundred);
    expect(next.bookLines.map((line) => line.journalLineId)).toContain(lines.minusTwoHundred);
  });

  it('S16 returns a reconciliation to in progress and refuses a blocked submit without claiming its key', async () => {
    const w = await world();
    const lines = await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.finance1);
    const submitted = await submitWithOneMatch(
      w,
      started.id,
      lines.stPlusThousand,
      lines.plusThousand,
    );
    await asUser(w, w.people.finance2, () =>
      w.approvals.act(
        submitted.approvalRequestId!,
        { action: 'return', expectedVersion: 1, comment: 'Please check the statement details.' },
        randomUUID(),
      ),
    );
    expect((await rawReconciliation(w, started.id))?.status).toBe('in_progress');
    expect(await auditCount(w, started.id, 'bank.reconciliation.returned')).toBe(1);

    const blocked = await world({ onlyFinance1: true });
    const blockedLines = await startScenario(blocked);
    const blockedStart = await startReconciliation(
      blocked,
      blocked.accounts.main,
      '800.00',
      blocked.people.finance1,
    );
    const opened = await asUser(blocked, blocked.people.finance1, () =>
      blocked.service.get(blockedStart.id),
    );
    const matched = await asUser(blocked, blocked.people.finance1, () =>
      blocked.service.match(
        blockedStart.id,
        {
          statementLineIds: [blockedLines.stPlusThousand],
          journalLineIds: [blockedLines.plusThousand],
          expectedVersion: opened.version,
        },
        randomUUID(),
      ),
    );
    const key = randomUUID();
    const blockedSubmit = () =>
      asUser(blocked, blocked.people.finance1, () =>
        blocked.service.submit(blockedStart.id, { expectedVersion: matched.version }, key),
      );
    await expect(blockedSubmit()).rejects.toMatchObject({
      status: 422,
      response: { code: 'NO_ELIGIBLE_APPROVER' },
    });
    expect((await rawReconciliation(blocked, blockedStart.id))?.status).toBe('in_progress');
    expect(await approvalRequestCount(blocked, blockedStart.id)).toBe(0);
    await expect(blockedSubmit()).rejects.toMatchObject({
      status: 422,
      response: { code: 'NO_ELIGIBLE_APPROVER' },
    });
  });
});

describe('reopen', () => {
  it('S11 reopens only with bank.entry.confirm and a reason', async () => {
    const w = await world();
    await startScenario(w);
    const started = await startReconciliation(w, w.accounts.main, '800.00', w.people.finance1);
    await approveWithFinance2(w, started.id);
    const approved = await asUser(w, w.people.finance1, () => w.service.get(started.id));
    const reason = 'Wrong statement balance';

    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.reopen(started.id, { expectedVersion: approved.version, reason }, randomUUID()),
      ),
    ).rejects.toMatchObject({ status: 403, response: { code: 'forbidden' } });

    const reopened = await asUser(w, w.people.finance1, () =>
      w.service.reopen(started.id, { expectedVersion: approved.version, reason }, randomUUID()),
    );
    expect(reopened).toMatchObject({
      status: 'in_progress',
      reopenReason: reason,
    });
    expect((await rawReconciliation(w, started.id))?.snapshot).toBeNull();
    expect(await auditCount(w, started.id, 'bank.reconciliation.reopened')).toBe(1);
    const audit = await ownerPool.query<{ meta: Record<string, unknown> }>(
      'SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = $3',
      [w.scope.tenantId, started.id, 'bank.reconciliation.reopened'],
    );
    expect(audit.rows[0]?.meta).toMatchObject({ reason });
  });

  it('S12 refuses all but the latest, while one is open, and in a hard-closed month', async () => {
    const olderWorld = await world();
    await startScenario(olderWorld);
    const older = await startReconciliation(
      olderWorld,
      olderWorld.accounts.main,
      '800.00',
      olderWorld.people.finance1,
      '2026-08-15',
    );
    await approveWithFinance2(olderWorld, older.id);
    const latest = await startReconciliation(
      olderWorld,
      olderWorld.accounts.main,
      '850.00',
      olderWorld.people.finance1,
      '2026-08-31',
    );
    await approveWithFinance2(olderWorld, latest.id);
    const olderApproved = await asUser(olderWorld, olderWorld.people.finance1, () =>
      olderWorld.service.get(older.id),
    );
    await expect(
      asUser(olderWorld, olderWorld.people.finance1, () =>
        olderWorld.service.reopen(
          older.id,
          { expectedVersion: olderApproved.version, reason: 'Correcting the later period' },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RECONCILIATION_LATER_EXISTS' },
    });

    const openWorld = await world();
    await startScenario(openWorld);
    const approvedBeforeOpen = await startReconciliation(
      openWorld,
      openWorld.accounts.main,
      '800.00',
      openWorld.people.finance1,
      '2026-08-15',
    );
    await approveWithFinance2(openWorld, approvedBeforeOpen.id);
    const approvedLatest = await startReconciliation(
      openWorld,
      openWorld.accounts.main,
      '850.00',
      openWorld.people.finance1,
      '2026-08-31',
    );
    await approveWithFinance2(openWorld, approvedLatest.id);
    await startReconciliation(
      openWorld,
      openWorld.accounts.main,
      '850.00',
      openWorld.people.finance1,
      '2026-09-15',
    );
    const approvedLatestDetail = await asUser(openWorld, openWorld.people.finance1, () =>
      openWorld.service.get(approvedLatest.id),
    );
    await expect(
      asUser(openWorld, openWorld.people.finance1, () =>
        openWorld.service.reopen(
          approvedLatest.id,
          { expectedVersion: approvedLatestDetail.version, reason: 'Correcting the latest period' },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RECONCILIATION_OPEN_EXISTS' },
    });

    const closedWorld = await world();
    await startScenario(closedWorld);
    const approvedInClosedPeriod = await startReconciliation(
      closedWorld,
      closedWorld.accounts.main,
      '850.00',
      closedWorld.people.finance1,
      '2026-08-31',
    );
    await approveWithFinance2(closedWorld, approvedInClosedPeriod.id);
    const periodName = await seedHardClosedPeriod(closedWorld);
    const closedDetail = await asUser(closedWorld, closedWorld.people.finance1, () =>
      closedWorld.service.get(approvedInClosedPeriod.id),
    );
    await expect(
      asUser(closedWorld, closedWorld.people.finance1, () =>
        closedWorld.service.reopen(
          approvedInClosedPeriod.id,
          { expectedVersion: closedDetail.version, reason: 'Correcting a closed period' },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'PERIOD_CLOSED',
        details: { periodName, accountingDate: '2026-08-31' },
      },
    });
  });
});

describe('close check', () => {
  it('C1 counts accounts not reconciled to the period end', async () => {
    const w = await world({ registerModule: true });
    const period = {
      id: randomUUID(),
      startDate: '2026-07-17',
      endDate: '2026-08-16',
    };
    await bookLine(w, w.accounts.main, { date: '2026-08-01', debit: '1000.00' });
    await bookLine(w, w.accounts.payroll, { date: '2026-08-01', debit: '1000.00' });
    await statementLine(w, w.accounts.main, {
      date: '2026-08-01',
      credit: '1000.00',
      description: 'Opening deposit',
    });
    await statementLine(w, w.accounts.payroll, {
      date: '2026-08-01',
      credit: '1000.00',
      description: 'Payroll deposit',
    });

    expect(await bankReconciliationCloseCheckResult(w, period)).toMatchObject({
      key: 'bank_reconciliations',
      registered: true,
      result: {
        ok: false,
        blockers: 2,
        detail: '2 bank accounts are not reconciled to 2026-08-16',
      },
    });

    const main = await startReconciliation(
      w,
      w.accounts.main,
      '1000.00',
      w.people.finance1,
      '2026-08-16',
    );
    await approveWith(w, main.id, w.people.finance1, w.people.finance2);
    const payroll = await startReconciliation(
      w,
      w.accounts.payroll,
      '1000.00',
      w.people.founder,
      '2026-08-20',
    );
    await approveWith(w, payroll.id, w.people.founder, w.people.finance1);

    expect(await bankReconciliationCloseCheckResult(w, period)).toMatchObject({
      key: 'bank_reconciliations',
      registered: true,
      result: {
        ok: true,
        blockers: 0,
        detail: 'Every bank account is reconciled',
      },
    });
  });
});

describe('payroll account and salary batches', () => {
  it('S13 hides payroll-account reconciliations without the payroll permission', async () => {
    const w = await world();
    const statementLineId = await statementLine(w, w.accounts.payroll, {
      date: '2026-08-10',
      debit: '85000.00',
      description: 'Salary Rich Moneyworth',
    });
    const journalLineId = await bookLine(w, w.accounts.payroll, {
      date: '2026-08-10',
      credit: '85000.00',
      sourceType: 'employee_payout',
      sourceId: randomUUID(),
    });
    const started = await startReconciliation(w, w.accounts.payroll, '-85000.00', w.people.founder);

    const hiddenList = await asUser(w, w.people.accountant1, () =>
      w.service.list({ limit: 25, offset: 0 }),
    );
    expect(hiddenList).toMatchObject({ rows: [], total: 0 });
    await expect(
      asUser(w, w.people.accountant1, () => w.service.get(started.id)),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Reconciliation not found' },
    });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.match(
          started.id,
          {
            statementLineIds: [statementLineId],
            journalLineIds: [journalLineId],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Reconciliation not found' },
    });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.start(startBody(w.accounts.payroll, '2026-08-31', '-85000.00'), randomUUID()),
      ),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Bank account not found' },
    });
    await expect(
      asUser(w, w.people.accountant1, () =>
        w.service.exclude(
          started.id,
          {
            statementLineId,
            reason: 'Salary line exclusion attempt',
            expectedVersion: started.version,
          },
          randomUUID(),
        ),
      ),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Reconciliation not found' },
    });

    const lineAfterDeniedExclude = await ownerPool.query<{ match_state: string }>(
      `SELECT match_state FROM app.bank_statement_lines
        WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
      [w.scope.tenantId, w.scope.organizationId, statementLineId],
    );
    expect(lineAfterDeniedExclude.rows[0]?.match_state).toBe('unmatched');

    const matched = await asUser(w, w.people.founder, () =>
      w.service.match(
        started.id,
        {
          statementLineIds: [statementLineId],
          journalLineIds: [journalLineId],
          expectedVersion: 1,
        },
        randomUUID(),
      ),
    );
    expect(matched.statementLines.find((line) => line.id === statementLineId)?.matchState).toBe(
      'matched',
    );
    expect(matched.bookLines).toHaveLength(1);

    const auditRows = await ownerPool.query<{
      after: unknown;
      meta: unknown;
    }>(
      `SELECT "after", meta FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2
          AND action IN ('bank.reconciliation.started', 'bank.reconciliation.matched')`,
      [w.scope.tenantId, started.id],
    );
    const auditText = JSON.stringify(auditRows.rows);
    expect(auditText).not.toContain('Salary Rich Moneyworth');
    expect(auditRows.rows).toHaveLength(2);

    const founderDetail = await asUser(w, w.people.founder, () => w.service.get(started.id));
    expect(founderDetail.statementLines[0]).toMatchObject({
      description: 'Salary Rich Moneyworth',
      matchState: 'matched',
    });
    expect(founderDetail.bookLines).toHaveLength(1);
  });

  it('S14 shows one total row for a salary batch on a non-payroll account', async () => {
    const w = await world();
    const batch = await salaryBatchBookLines(w, w.accounts.main, [
      '85000.00',
      '60000.00',
      '40000.00',
    ]);
    await statementLine(w, w.accounts.main, {
      date: '2026-08-10',
      debit: '185000.00',
      description: 'Salary batch',
    });
    const started = await startReconciliation(
      w,
      w.accounts.main,
      '-185000.00',
      w.people.accountant1,
    );

    const accountantDetail = await asUser(w, w.people.accountant1, () => w.service.get(started.id));
    const representativeId = [...batch.journalLineIds].sort()[0]!;
    expect(accountantDetail.bookLines).toHaveLength(1);
    expect(accountantDetail.bookLines[0]).toMatchObject({
      journalLineId: representativeId,
      sourceType: 'payout_batch',
      sourceNumber: batch.batchNumber,
      memo: 'Salary batch',
      moneyOut: '185000.00',
    });
    expect(accountantDetail.bookLines.map((line) => line.moneyOut)).not.toContain('85000.00');

    const founderDetail = await asUser(w, w.people.founder, () => w.service.get(started.id));
    expect(founderDetail.bookLines).toHaveLength(3);
    expect(founderDetail.bookLines.map((line) => line.moneyOut).sort()).toEqual([
      '40000.00',
      '60000.00',
      '85000.00',
    ]);
  });

  it('S15 matches the salary batch total and keeps the grouped view after matching', async () => {
    const w = await world();
    const batch = await salaryBatchBookLines(w, w.accounts.main, [
      '85000.00',
      '60000.00',
      '40000.00',
    ]);
    const statementLineId = await statementLine(w, w.accounts.main, {
      date: '2026-08-10',
      debit: '185000.00',
      description: 'Salary batch',
    });
    const started = await startReconciliation(
      w,
      w.accounts.main,
      '-185000.00',
      w.people.accountant1,
    );
    const before = await asUser(w, w.people.accountant1, () => w.service.get(started.id));
    const representativeId = [...batch.journalLineIds].sort()[0]!;
    expect(before.bookLines).toHaveLength(1);
    expect(before.bookLines[0]?.journalLineId).toBe(representativeId);

    const matched = await asUser(w, w.people.accountant1, () =>
      w.service.match(
        started.id,
        {
          statementLineIds: [statementLineId],
          journalLineIds: [representativeId],
          expectedVersion: before.version,
        },
        randomUUID(),
      ),
    );
    expect(matched.groups).toHaveLength(1);
    expect(matched.groups[0]?.journalLineIds).toEqual([representativeId]);
    expect(matched.bookLines).toHaveLength(1);
    expect(matched.bookLines[0]).toMatchObject({ journalLineId: representativeId, matched: true });

    const persisted = await ownerPool.query<{ journal_line_count: string }>(
      `SELECT count(*)::text AS journal_line_count FROM app.bank_match_items
        WHERE tenant_id = $1 AND organization_id = $2
          AND group_id = $3 AND journal_line_id IS NOT NULL`,
      [w.scope.tenantId, w.scope.organizationId, matched.groups[0]!.id],
    );
    expect(Number(persisted.rows[0]?.journal_line_count)).toBe(3);
  });
});
