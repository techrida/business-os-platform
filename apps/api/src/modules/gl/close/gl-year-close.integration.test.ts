// Integration tests of GlYearCloseService (P7 unit F25): Y1 to Y5.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/gl-year-close.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  type CloseCheckResult,
  type FiscalYearDto,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { JournalBuilder } from '../engine/journal-builder';
import { GlPosterService } from '../engine/gl-poster.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { LedgerService } from '../../ledger/ledger.service';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPeriodReopenSubject } from '../periods/gl-period-reopen.subject';
import { GlPeriodsCaller } from '../periods/gl-periods.caller';
import { GlPeriodsController } from '../periods/gl-periods.controller';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from '../periods/gl-periods.rules';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let audit: AuditService;
let approvals: ApprovalsService;
let periods: GlPeriodsController;
let closeCtl: GlCloseController;
let poster: GlPosterService;
const ledger = new LedgerService();

interface World {
  scope: TxScope;
  idpOrgId: string;
  finance1: string;
  finance2: string;
  founder: string;
}

const current: { world: World | null; userId: string; role: RoleKey } = {
  world: null,
  userId: '',
  role: 'finance',
};

function as(w: World, userId: string, role: RoleKey = 'finance'): void {
  current.world = w;
  current.userId = userId;
  current.role = role;
}

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...current.world!.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.world!.idpOrgId,
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<Permission, Scope>,
});

const caller = {
  current: () => ({
    scope: current.world!.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-year-close-test' },
    principal: principalNow(),
  }),
};

const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};

const rolesOf = new Map<string, Record<string, string[]>>();
const directory = {
  userIdsWithRole: vi.fn((scope: TxScope, role: string) =>
    Promise.resolve(rolesOf.get(scope.tenantId)?.[role] ?? []),
  ),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const key = () => randomUUID();

async function httpErrorOf(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

const bodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; message?: string; details?: Record<string, string> };

async function asSystem(
  w: { scope: TxScope },
  work: (c: PoolClient) => Promise<unknown>,
): Promise<void> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-year-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    await work(c);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const staff = async (roleKey: string) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
  const w: World = {
    scope,
    idpOrgId,
    finance1: await staff('finance'),
    finance2: await staff('finance'),
    founder: await staff('founder'),
  };
  rolesOf.set(tenantId, { finance: [w.finance1, w.finance2], founder: [w.founder] });
  await asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
       VALUES ($1, $2, 'live', now(), $3::uuid, 1)`,
      [w.scope.tenantId, w.scope.organizationId, w.finance1],
    ),
  );
  as(w, w.founder, 'founder');
  const clock = () => new Date();
  const admin = new ApprovalsAdminService(db, audit, caller, clock);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), clock);
  await admin.createWorkflow({
    key: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
    name: 'Period reopen',
    spec: GL_PERIOD_REOPEN_WORKFLOW_SPEC,
  });
  await publisher.publish(GL_PERIOD_REOPEN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
  as(w, w.finance1);
  return w;
}

async function setPeriods(
  w: World,
  periodsList: { id: string }[],
  hardCount: number,
  lastStatus?: 'soft_closed',
): Promise<void> {
  for (const [index, period] of periodsList.entries()) {
    const status =
      index < hardCount ? 'hard_closed' : index === hardCount && lastStatus ? lastStatus : 'open';
    await asSystem(w, (c) =>
      c.query(
        `UPDATE app.fiscal_periods
            SET status = $2,
                soft_closed_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END,
                soft_closed_by = CASE WHEN $2 = 'open' THEN NULL ELSE $3::uuid END,
                hard_closed_at = CASE WHEN $2 = 'hard_closed' THEN now() END,
                hard_closed_by = CASE WHEN $2 = 'hard_closed' THEN $3::uuid END
          WHERE id = $1`,
        [period.id, status, w.finance1],
      ),
    );
  }
}

async function insertAccount(
  w: World,
  code: string,
  type: string,
  normalSide: string,
): Promise<string> {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-year-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
       VALUES ($1, $2, $3, $3, $4, $5, '2020-01-01') RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, code, type, normalSide],
    );
    await c.query('COMMIT');
    return rows[0]!.id;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function setRole(w: World, roleKey: string, glAccountId: string): Promise<void> {
  await asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_account_roles (tenant_id, organization_id, role_key, gl_account_id, effective_from)
       VALUES ($1, $2, $3, $4, '2020-01-01')`,
      [w.scope.tenantId, w.scope.organizationId, roleKey, glAccountId],
    ),
  );
}

async function insertJournal(
  w: World,
  accountingDate: string,
  lines: { accountId: string; debit: string; credit: string }[],
): Promise<void> {
  const total = lines.reduce((sum, line) => sum + Number(line.debit), 0);
  const sourceId = randomUUID();
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-year-close-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const ev = await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
       VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued', $4) RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, sourceId, accountingDate],
    );
    const journal = await c.query<{ id: string }>(
      `INSERT INTO app.journals
         (tenant_id, organization_id, generation, posting_event_id, accounting_date, document_date,
          journal_type, source_type, source_id, total_npr)
       VALUES ($1, $2, 1, $3, $4, $4, 'system', 'tax_invoice', $5, $6) RETURNING id`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        ev.rows[0]!.id,
        accountingDate,
        sourceId,
        total.toFixed(2),
      ],
    );
    for (const [index, line] of lines.entries()) {
      await c.query(
        `INSERT INTO app.journal_lines
           (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr, credit_npr,
            currency, amount, fx_rate, accounting_date, generation)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', $8, 1, $9, 1)`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          journal.rows[0]!.id,
          index + 1,
          line.accountId,
          line.debit,
          line.credit,
          line.debit !== '0.00' ? line.debit : line.credit,
          accountingDate,
        ],
      );
    }
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

let ruleVersion = 0;
async function seedYearCloseRules(w: World): Promise<void> {
  ruleVersion += 1;
  await asSystem(w, async (c) => {
    const set = await c.query<{ id: string }>(
      `INSERT INTO app.posting_rule_sets (tenant_id, organization_id, version, status, is_example, created_by)
       VALUES ($1, $2, $3, 'draft', false, $4) RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, ruleVersion, w.finance1],
    );
    const rules = [
      ['income_close', 1, 'debit', 'link', null, 'self'],
      ['income_close', 2, 'credit', 'role', 'retained_earnings', null],
      ['expense_close', 1, 'debit', 'role', 'retained_earnings', null],
      ['expense_close', 2, 'credit', 'link', null, 'self'],
    ] as const;
    for (const [component, lineNo, side, source, roleKey, linkPurpose] of rules) {
      await c.query(
        `INSERT INTO app.posting_rules
           (tenant_id, organization_id, rule_set_id, event_type, component_key, line_no, side, account_source, role_key, link_purpose)
         VALUES ($1, $2, $3, 'finance.year.closed', $4, $5, $6, $7, $8, $9)`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          set.rows[0]!.id,
          component,
          lineNo,
          side,
          source,
          roleKey,
          linkPurpose,
        ],
      );
    }
    await c.query(
      `UPDATE app.posting_rule_sets
          SET status = 'active', effective_from = '2020-01-01', activated_at = now()
        WHERE id = $1`,
      [set.rows[0]!.id],
    );
  });
}

async function accountMovements(w: World, accountIds: string[]): Promise<Map<string, string>> {
  const { rows } = await ownerPool.query<{ gl_account_id: string; net: string }>(
    `SELECT gl_account_id, coalesce(sum(debit_npr - credit_npr), 0)::text AS net
       FROM app.journal_lines
      WHERE tenant_id = $1 AND organization_id = $2 AND gl_account_id = ANY($3::uuid[])
      GROUP BY gl_account_id`,
    [w.scope.tenantId, w.scope.organizationId, accountIds],
  );
  return new Map(rows.map((row) => [row.gl_account_id, row.net]));
}

let yearId = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());
  const registry = new CloseCheckRegistry();
  registerPassingChecks(registry, ['bank_reconciliations', 'inventory']);
  registry.register({
    key: 'bank_reconciliations',
    run: () =>
      Promise.resolve({ ok: true, blockers: 0, detail: 'Stub check passes' } as CloseCheckResult),
  });
  new InventoryCloseCheck(registry, {} as never).onModuleInit();
  const events = new EventsService();
  poster = new GlPosterService(
    new TenantRunner(db),
    new JournalBuilder(),
    new PostingLoaderRegistry(),
    new PostingGateRegistry(),
    { issue: vi.fn() } as never,
    notify as unknown as NotifyService,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [GlPeriodsController, GlCloseController],
    providers: [
      GlPeriodsService,
      GlCloseService,
      GlYearCloseService,
      { provide: DB, useValue: db },
      { provide: GlPeriodsCaller, useValue: caller },
      { provide: GlCloseCaller, useValue: caller },
      { provide: AuditService, useValue: audit },
      { provide: ApprovalsService, useValue: approvals },
      { provide: EventsService, useValue: events },
      { provide: CloseCheckRegistry, useValue: registry },
      { provide: LedgerService, useValue: ledger },
      {
        provide: GlPosterService,
        useValue: new GlPosterService(
          {} as never,
          {} as never,
          new PostingLoaderRegistry(),
          new PostingGateRegistry(),
          {} as never,
          {} as never,
        ),
      },
      { provide: RoleCache, useValue: new RoleCache(db) },
    ],
  }).compile();
  const periodsService = moduleRef.get(GlPeriodsService);
  const close = moduleRef.get(GlCloseService);
  approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
  close.onModuleInit();
  periods = moduleRef.get(GlPeriodsController);
  closeCtl = moduleRef.get(GlCloseController);
  yearId = 'pending';
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function makeYear(
  w: World,
): Promise<{ year: FiscalYearDto; periodsList: FiscalYearDto['periods'] }> {
  as(w, w.finance1);
  const year = await periods.createYear(key(), { fiscalYear: '2082/83' });
  yearId = year.id;
  return { year, periodsList: year.periods };
}

async function closeYear(w: World, expectedVersion: number): Promise<FiscalYearDto> {
  as(w, w.finance1);
  return closeCtl.closeYear(yearId, key(), { expectedVersion });
}

async function yearNow(w: World): Promise<FiscalYearDto> {
  as(w, w.finance1);
  return (await periods.listYears()).find((y) => y.id === yearId)!;
}

function moneyText(net: string | undefined): string {
  return moneyToString(parseMoney(net ?? '0'));
}

async function setupProfitableYear(w: World): Promise<{
  year: FiscalYearDto;
  periodsList: FiscalYearDto['periods'];
  income: string;
  expense: string;
  retained: string;
  cash: string;
}> {
  await seedYearCloseRules(w);
  const { year, periodsList } = await makeYear(w);
  const cash = await insertAccount(w, 'CASH', 'asset', 'debit');
  const income = await insertAccount(w, 'INC', 'income', 'credit');
  const expense = await insertAccount(w, 'EXP', 'expense', 'debit');
  const retained = await insertAccount(w, 'RET', 'equity', 'credit');
  await setRole(w, 'retained_earnings', retained);
  await insertJournal(w, periodsList[0]!.startDate, [
    { accountId: cash, debit: '5000.00', credit: '0.00' },
    { accountId: income, debit: '0.00', credit: '5000.00' },
  ]);
  await insertJournal(w, periodsList[1]!.startDate, [
    { accountId: expense, debit: '1200.00', credit: '0.00' },
    { accountId: cash, debit: '0.00', credit: '1200.00' },
  ]);
  await setPeriods(w, periodsList, 12);
  return { year, periodsList, income, expense, retained, cash };
}

async function postingEventOf(
  w: World,
  eventType: string,
): Promise<{ id: string; source_id: string; reverses_event_id: string | null }[]> {
  const { rows } = await ownerPool.query<{
    id: string;
    source_id: string;
    reverses_event_id: string | null;
  }>(
    `SELECT id, source_id, reverses_event_id FROM app.posting_events
      WHERE tenant_id = $1 AND source_type = 'fiscal_year_close' AND event = $2
      ORDER BY created_at, id`,
    [w.scope.tenantId, eventType],
  );
  return rows;
}

async function journalOfEvent(
  eventId: string,
): Promise<{ id: string; lines: { glAccountId: string; debit: string; credit: string }[] }> {
  const j = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.journals WHERE posting_event_id = $1 AND generation = 1',
    [eventId],
  );
  const id = j.rows[0]!.id;
  const lines = await ownerPool.query<{
    gl_account_id: string;
    debit_npr: string;
    credit_npr: string;
  }>(
    `SELECT gl_account_id, debit_npr::text, credit_npr::text FROM app.journal_lines
      WHERE journal_id = $1 ORDER BY line_no`,
    [id],
  );
  return {
    id,
    lines: lines.rows.map((l) => ({
      glAccountId: l.gl_account_id,
      debit: l.debit_npr,
      credit: l.credit_npr,
    })),
  };
}

async function approveReopenRequest(w: World, requestId: string): Promise<void> {
  as(w, w.founder, 'founder');
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  await approvals.act(requestId, { action: 'approve', expectedVersion: rows[0]!.version }, key());
}

describe('year close', () => {
  it('Y1: year close is refused while a month is open or with no retained earnings account', async () => {
    const w = await newWorld();
    const { year, periodsList } = await makeYear(w);
    await setPeriods(w, periodsList, 11, 'soft_closed');
    const openErr = await httpErrorOf(() => closeYear(w, year.version));
    expect(openErr.getStatus()).toBe(409);
    expect(bodyOf(openErr).code).toBe('fiscal_year_periods_open');
    expect(bodyOf(openErr).details).toEqual({ periods: periodsList[11]!.name });

    const equity = await insertAccount(w, 'EQ', 'equity', 'credit');
    const income = await insertAccount(w, 'INC', 'income', 'credit');
    await insertJournal(w, periodsList[11]!.startDate, [
      { accountId: equity, debit: '100.00', credit: '0.00' },
      { accountId: income, debit: '0.00', credit: '100.00' },
    ]);
    await setPeriods(w, periodsList, 12);
    const roleErr = await httpErrorOf(() => closeYear(w, year.version));
    expect(roleErr.getStatus()).toBe(409);
    expect(bodyOf(roleErr).code).toBe('retained_earnings_role_missing');
  });

  it('Y2: the year close journal zeroes income and expense', async () => {
    const w = await newWorld();
    const { year, income, expense, retained } = await setupProfitableYear(w);
    const closed = await closeYear(w, year.version);
    expect(closed.status).toBe('closed');
    expect(closed.closingJournalId).toBeNull();

    const closedEvents = await postingEventOf(w, 'finance.year.closed');
    expect(closedEvents).toHaveLength(1);
    const eventId = closedEvents[0]!.id;
    expect(await poster.postOne(w.scope, eventId)).toBe('posted');
    const journal = await journalOfEvent(eventId);
    const after = await yearNow(w);
    expect(after.status).toBe('closed');
    expect(after.closingJournalId).toBe(journal.id);

    const balances = await accountMovements(w, [income, expense, retained]);
    expect(moneyText(balances.get(income))).toBe('0.00');
    expect(moneyText(balances.get(expense))).toBe('0.00');
    expect(moneyText(balances.get(retained))).toBe('-3800.00');
  });

  it('Y3: a year with no income or expense closes without a journal', async () => {
    const w = await newWorld();
    const { year, periodsList } = await makeYear(w);
    const equity = await insertAccount(w, 'EQ', 'equity', 'credit');
    const cash = await insertAccount(w, 'CASH', 'asset', 'debit');
    await insertJournal(w, periodsList[0]!.startDate, [
      { accountId: cash, debit: '500.00', credit: '0.00' },
      { accountId: equity, debit: '0.00', credit: '500.00' },
    ]);
    await setPeriods(w, periodsList, 12);
    const closed = await closeYear(w, year.version);
    expect(closed.status).toBe('closed');
    expect(closed.closingJournalId).toBeNull();
    expect(await postingEventOf(w, 'finance.year.closed')).toEqual([]);
  });

  it('Y4: an approved reopen of a month reverses the year close', async () => {
    const w = await newWorld();
    const { year, periodsList, income, expense } = await setupProfitableYear(w);
    await closeYear(w, year.version);
    const closedEvents = await postingEventOf(w, 'finance.year.closed');
    const closedEventId = closedEvents[0]!.id;
    expect(await poster.postOne(w.scope, closedEventId)).toBe('posted');

    as(w, w.finance1);
    const m3 = (await yearNow(w)).periods[2]!;
    const requested = await periods.requestReopen(m3.id, key(), {
      expectedVersion: m3.version,
      reason: 'Late document',
    });
    await approveReopenRequest(w, requested.reopenRequestId!);

    const after = await yearNow(w);
    expect(after.status).toBe('open');
    expect(after.closingJournalId).toBeNull();
    const closeRow = await ownerPool.query<{ reopened_at: string | null }>(
      `SELECT reopened_at::text FROM app.fiscal_year_closes
        WHERE tenant_id = $1 AND fiscal_year_id = $2 ORDER BY revision DESC LIMIT 1`,
      [w.scope.tenantId, year.id],
    );
    expect(closeRow.rows[0]?.reopened_at).not.toBeNull();

    const reopenEvents = await postingEventOf(w, 'finance.year.reopened');
    expect(reopenEvents).toHaveLength(1);
    expect(reopenEvents[0]!.reverses_event_id).toBe(closedEventId);
    expect(await poster.postOne(w.scope, reopenEvents[0]!.id)).toBe('posted');
    const balances = await accountMovements(w, [income, expense]);
    expect(moneyText(balances.get(income))).toBe('-5000.00');
    expect(moneyText(balances.get(expense))).toBe('1200.00');
    const auditRows = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'gl.fiscal_year.reopened'`,
      [w.scope.tenantId],
    );
    expect(auditRows.rows[0]?.n).toBe(1);
  });

  it('Y5: closing again after a reopen books a new close for revision 2', async () => {
    const w = await newWorld();
    const { year, periodsList } = await setupProfitableYear(w);
    await closeYear(w, year.version);
    const closedEvents = await postingEventOf(w, 'finance.year.closed');
    const firstEventId = closedEvents[0]!.id;
    expect(await poster.postOne(w.scope, firstEventId)).toBe('posted');
    const firstJournal = await journalOfEvent(firstEventId);

    as(w, w.finance1);
    const m3 = (await yearNow(w)).periods[2]!;
    const requested = await periods.requestReopen(m3.id, key(), {
      expectedVersion: m3.version,
      reason: 'Late document',
    });
    await approveReopenRequest(w, requested.reopenRequestId!);
    const reopenEvents = await postingEventOf(w, 'finance.year.reopened');
    expect(await poster.postOne(w.scope, reopenEvents[0]!.id)).toBe('posted');

    // Hard close M3 again (real flow: sign all items, second person hard closes).
    as(w, w.finance1);
    const m3Again = (await yearNow(w)).periods[2]!;
    expect(m3Again.status).toBe('soft_closed');
    let dto = await closeCtl.getChecklist(m3Again.id);
    for (const item of dto.items) {
      if (item.state !== 'open') continue;
      dto = await closeCtl.sign(m3Again.id, item.key, key(), {
        expectedVersion: item.version,
      });
    }
    as(w, w.finance2);
    const hard = await periods.hardClose(m3Again.id, key(), {
      expectedVersion: m3Again.version,
    });
    expect(hard.status).toBe('hard_closed');

    const beforeSecond = await yearNow(w);
    const second = await closeYear(w, beforeSecond.version);
    expect(second.status).toBe('closed');
    const closeRows = await ownerPool.query<{ id: string; revision: number }>(
      `SELECT id, revision FROM app.fiscal_year_closes
        WHERE tenant_id = $1 AND fiscal_year_id = $2 ORDER BY revision`,
      [w.scope.tenantId, year.id],
    );
    expect(closeRows.rows.map((row) => row.revision)).toEqual([1, 2]);
    const secondEvents = await postingEventOf(w, 'finance.year.closed');
    expect(secondEvents).toHaveLength(2);
    const newEvent = secondEvents.find((e) => e.source_id !== closedEvents[0]!.source_id)!;
    expect(newEvent.source_id).toBe(closeRows.rows[1]!.id);
    expect(await poster.postOne(w.scope, newEvent.id)).toBe('posted');
    const secondJournal = await journalOfEvent(newEvent.id);
    expect(secondJournal.lines.map((l) => [l.glAccountId, l.debit, l.credit]).sort()).toEqual(
      firstJournal.lines.map((l) => [l.glAccountId, l.debit, l.credit]).sort(),
    );
  });
});
