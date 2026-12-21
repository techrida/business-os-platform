// Integration tests of GlYearCloseService (P7 unit F25): Y1 to Y5.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/gl-year-close.integration.test.ts
import 'reflect-metadata';

import { type CloseCheckResult, type FiscalYearDto, type RoleKey } from '@bos/contracts';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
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
import { GlPeriodsService } from '../periods/gl-periods.service';
import {
  bodyOf,
  createPeriodsHarness,
  dummyGlPoster,
  httpErrorOf,
  key,
  type FullPeriodsWorld as World,
  type PeriodsHarness,
} from '../periods/test/harness';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: PeriodsHarness;
let ownerPool: PeriodsHarness['ownerPool'];
let approvals: PeriodsHarness['approvals'];
let periods: GlPeriodsController;
let closeCtl: GlCloseController;
let poster: GlPosterService;
const ledger = new LedgerService();

const as = (w: World, userId: string, role: RoleKey = 'finance') => h.as(w, userId, role);
const newWorld = () => h.newWorld({ liveBooks: true }) as Promise<World>;
const insertAccount = (w: World, code: string, type: string, normalSide: string) =>
  h.insertAccount(w, code, type, normalSide);
const insertJournal = (
  w: World,
  accountingDate: string,
  lines: { accountId: string; debit: string; credit: string }[],
) => h.insertJournal(w, accountingDate, lines);

async function setPeriods(
  w: World,
  periodsList: { id: string }[],
  hardCount: number,
  lastStatus?: 'soft_closed',
): Promise<void> {
  for (const [index, period] of periodsList.entries()) {
    const status =
      index < hardCount ? 'hard_closed' : index === hardCount && lastStatus ? lastStatus : 'open';
    await h.asSystem(w, (c) =>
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

async function setRole(w: World, roleKey: string, glAccountId: string): Promise<void> {
  await h.asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_account_roles (tenant_id, organization_id, role_key, gl_account_id, effective_from)
       VALUES ($1, $2, $3, $4, '2020-01-01')`,
      [w.scope.tenantId, w.scope.organizationId, roleKey, glAccountId],
    ),
  );
}

let ruleVersion = 0;
async function seedYearCloseRules(w: World): Promise<void> {
  ruleVersion += 1;
  await h.asSystem(w, async (c) => {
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
  const { rows } = await h.ownerPool.query<{ gl_account_id: string; net: string }>(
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
  h = await createPeriodsHarness({ maxAppPool: 8, correlationId: 'gl-year-close-test' });
  ({ ownerPool, approvals } = h);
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
    new TenantRunner(h.db),
    new JournalBuilder(),
    new PostingLoaderRegistry(),
    new PostingGateRegistry(),
    { issue: vi.fn() } as never,
    h.notify as unknown as NotifyService,
  );
  const moduleRef = h.trackModule(
    await Test.createTestingModule({
      controllers: [GlPeriodsController, GlCloseController],
      providers: [
        GlPeriodsService,
        GlCloseService,
        GlYearCloseService,
        { provide: DB, useValue: h.db },
        { provide: GlPeriodsCaller, useValue: h.caller },
        { provide: GlCloseCaller, useValue: h.caller },
        { provide: AuditService, useValue: h.audit },
        { provide: ApprovalsService, useValue: h.approvals },
        { provide: EventsService, useValue: events },
        { provide: CloseCheckRegistry, useValue: registry },
        { provide: LedgerService, useValue: ledger },
        { provide: GlPosterService, useValue: dummyGlPoster() },
        { provide: RoleCache, useValue: new RoleCache(h.db) },
      ],
    }).compile(),
  );
  const periodsService = moduleRef.get(GlPeriodsService);
  const close = moduleRef.get(GlCloseService);
  h.approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
  close.onModuleInit();
  periods = moduleRef.get(GlPeriodsController);
  closeCtl = moduleRef.get(GlCloseController);
  yearId = 'pending';
}, 180_000);

afterAll(async () => {
  await h?.close();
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
    const { year, income, expense } = await setupProfitableYear(w);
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
    const { year } = await setupProfitableYear(w);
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
