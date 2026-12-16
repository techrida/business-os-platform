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
  glAccountLinks,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  postingEvents,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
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
import { BANK_RECONCILIATION_WORKFLOW_SPEC } from './bank-reconciliation.rules';
import { BankReconciliationReader } from './bank-reconciliation.reader';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';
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

async function world(options: { onlyFinance1?: boolean } = {}): Promise<World> {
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
  w.caller = caller as BankReconciliationsCaller;
  const audit = new AuditService(db);
  const approvalNotify = {
    notifyUser: w.notify.notifyUser,
    notifyRole: w.notify.notifyRole,
  };
  const usersDirectory = {
    userIdsWithRole: async (_scope: TxScope, role: RoleKey) =>
      role === 'finance' ? w.financeUsers : role === 'founder' ? [users.founder.userId] : [],
    emailOf: async () => null,
  } as unknown as UserDirectory;
  w.approvals = new ApprovalsService(
    db,
    audit,
    approvalNotify,
    usersDirectory,
    caller as never,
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
  w.approvals.registerSubject(new BankReconciliationSubject(w.service));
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
  await bookLine(w, w.accounts.main, { date: '2026-08-20', debit: '50.00' });
  const stPlusThousand = await statementLine(w, w.accounts.main, {
    date: '2026-08-01',
    credit: '1000.00',
    description: 'Deposit',
  });
  await statementLine(w, w.accounts.main, {
    date: '2026-08-05',
    debit: '200.00',
    description: 'Withdrawal',
  });
  return { plusThousand, minusTwoHundred, stPlusThousand };
}

async function approveWithFinance2(w: World, reconciliationId: string): Promise<void> {
  const detail = await asUser(w, w.people.finance1, () => w.service.get(reconciliationId));
  const submitted = await asUser(w, w.people.finance1, () =>
    w.service.submit(reconciliationId, { expectedVersion: detail.version }, randomUUID()),
  );
  if (!submitted.approvalRequestId) throw new Error('submit did not create an approval request');
  await asUser(w, w.people.finance2, () =>
    w.approvals.act(
      submitted.approvalRequestId!,
      { action: 'approve', expectedVersion: 1 },
      randomUUID(),
    ),
  );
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
