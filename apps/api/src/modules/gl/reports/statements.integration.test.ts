import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { ReportLayoutKind, SaveReportLayoutBody } from '@bos/contracts';
import { PERMISSIONS } from '@bos/contracts';
import {
  adviserSignoffs,
  documents,
  fiscalYears,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  projects,
  scoped,
} from '@bos/db';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { systemActor, withTx } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { GlReportsModule } from './gl-reports.module';
import { ReportLayoutsService, reportLayoutsExampleSource } from './report-layouts.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';
import { TrialBalanceService } from './trial-balance.service';
import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';

type FixtureLine = {
  code: string;
  debit: string;
  credit: string;
  projectId?: string;
};

type StatementFixture = {
  world: World;
  statements: StatementsService;
  layouts: ReportLayoutsService;
  examples: ExampleConfigRegistry;
  accountIds: ReadonlyMap<string, string>;
  poster: { unpostedCount: () => Promise<number> };
};

let harness: LoaderHarness;
let current: World;

const principal = {
  get grants() {
    return new Map();
  },
};
const caller = {
  current: () => ({ scope: current.scope, actor: current.user, principal }),
};
const auditEvents: { action: string; entityType: string; entityId: string; meta?: unknown }[] = [];
const audit = {
  record: (_tx: unknown, entry: (typeof auditEvents)[number]) => {
    auditEvents.push(entry);
    return Promise.resolve(undefined);
  },
} as unknown as AuditService;

beforeAll(async () => {
  harness = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await harness?.stop();
});

describe('statement figures', () => {
  it("profit and loss sums the period's lines of the current generation", async () => {
    const fixture = await setup(['profit_and_loss']);
    await journal(fixture.world, '2026-06-18', [
      { code: '1000', debit: '800.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '800.00' },
    ]);
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '1000.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '1000.00' },
    ]);
    await journal(fixture.world, '2026-07-20', [
      { code: '5000', debit: '400.00', credit: '0.00' },
      { code: '1000', debit: '0.00', credit: '400.00' },
    ]);
    await journal(
      fixture.world,
      '2026-07-22',
      [
        { code: '1000', debit: '900.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '900.00' },
      ],
      2,
    );

    const dto = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });

    expect(dto.lines.map((line) => line.amountNpr)).toEqual(['1000.00', '400.00', '600.00']);
  });

  it('missing layout answers 409', async () => {
    const fixture = await setup([]);
    await expect(
      fixture.statements.profitAndLoss({ from: '2026-07-01', to: '2026-07-31' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'report_layout_missing' },
    });
  });

  it('comparison fills compareNpr', async () => {
    const fixture = await setup(['profit_and_loss']);
    await journal(fixture.world, '2026-06-18', [
      { code: '1000', debit: '800.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '800.00' },
    ]);
    await journal(fixture.world, '2026-06-22', [
      { code: '5000', debit: '300.00', credit: '0.00' },
      { code: '1000', debit: '0.00', credit: '300.00' },
    ]);
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '1000.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '1000.00' },
    ]);
    await journal(fixture.world, '2026-07-20', [
      { code: '5000', debit: '400.00', credit: '0.00' },
      { code: '1000', debit: '0.00', credit: '400.00' },
    ]);

    const dto = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
      compareFrom: '2026-06-01',
      compareTo: '2026-06-30',
    });

    expect(dto.lines.map((line) => [line.amountNpr, line.compareNpr])).toEqual([
      ['1000.00', '800.00'],
      ['400.00', '300.00'],
      ['600.00', '500.00'],
    ]);
    expect(dto.lines[0]?.accounts[0]).toMatchObject({
      id: fixture.accountIds.get('4000'),
      amountNpr: '1000.00',
      compareNpr: '800.00',
    });
  });

  it("project filter keeps only that project's lines", async () => {
    const fixture = await setup(['profit_and_loss']);
    const projectId = await createProject(fixture.world);
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '200.00', credit: '0.00', projectId },
      { code: '4000', debit: '0.00', credit: '200.00', projectId },
    ]);
    await journal(fixture.world, '2026-07-14', [
      { code: '1000', debit: '100.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '100.00' },
    ]);

    const dto = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
      projectId,
    });

    expect(dto.lines[0]?.amountNpr).toBe('200.00');
  });

  it('assets equal liabilities plus equity on any date', async () => {
    const fixture = await setup(['balance_sheet']);
    await seedThreeMonths(fixture.world);

    for (const asOf of ['2026-06-30', '2026-07-15', '2026-07-31', '2026-08-31']) {
      const dto = await fixture.statements.balanceSheet({ asOf });
      expect(dto.lines[0]?.amountNpr, asOf).toBe(dto.lines[4]?.amountNpr);
    }
  });

  it('profit equals the movement in equity', async () => {
    const fixture = await setup(['profit_and_loss', 'balance_sheet']);
    await seedThreeMonths(fixture.world);
    const monthProfit = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    const june = await fixture.statements.balanceSheet({ asOf: '2026-06-30' });
    const july = await fixture.statements.balanceSheet({ asOf: '2026-07-31' });
    const juneEquityAndUnclosedProfit = parseMoney(june.lines[2]!.amountNpr).plus(
      parseMoney(june.lines[3]!.amountNpr),
    );
    const julyEquityAndUnclosedProfit = parseMoney(july.lines[2]!.amountNpr).plus(
      parseMoney(july.lines[3]!.amountNpr),
    );

    expect(moneyToString(julyEquityAndUnclosedProfit.minus(juneEquityAndUnclosedProfit))).toBe(
      monthProfit.lines[2]?.amountNpr,
    );
  });

  it('balance sheet reconciles to the trial balance', async () => {
    const fixture = await setup(['balance_sheet']);
    await seedThreeMonths(fixture.world);
    const statement = await fixture.statements.balanceSheet({ asOf: '2026-07-31' });
    const trialBalance = new TrialBalanceService(
      harness.db,
      caller as never,
      audit,
      fixture.poster as never,
      fixture.examples,
    );
    const trial = await trialBalance.trialBalance({ asOf: '2026-07-31' });
    const postable = await withTx(harness.db, fixture.world.scope, fixture.world.user, (tx) =>
      tx
        .select({ id: glAccounts.id })
        .from(glAccounts)
        .where(scoped(fixture.world.scope).where(glAccounts)),
    );
    const postableIds = new Set(postable.map((row) => row.id));
    const assets = trial.rows
      .filter((row) => row.type === 'asset' && postableIds.has(row.account.id))
      .reduce((sum, row) => sum.plus(parseMoney(row.closingNpr)), new Dec(0));
    const liabilities = trial.rows
      .filter((row) => row.type === 'liability' && postableIds.has(row.account.id))
      .reduce((sum, row) => sum.minus(parseMoney(row.closingNpr)), new Dec(0));

    expect(statement.lines[0]?.amountNpr).toBe(moneyToString(assets));
    expect(statement.lines[1]?.amountNpr).toBe(moneyToString(liabilities));
  });

  it('banners: trial state, unposted events, reviewed', async () => {
    const fixture = await setup(['profit_and_loss']);
    const before = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    expect(before.booksState).toBe('trial');
    expect(before.unpostedEvents).toBe(0);
    expect(before.isExample).toBe(true);
    expect(before.reviewed).toBe(false);

    const signoffId = await createStatementsSignoff(fixture.world, before.layoutId);
    await withTx(harness.db, fixture.world.scope, systemActor('f26-statements-test'), (tx) =>
      reportLayoutsExampleSource.markReviewed(
        tx,
        fixture.world.scope,
        [before.layoutId],
        signoffId,
      ),
    );
    const after = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    expect(after.reviewed).toBe(true);
  });
});

describe('statement scope, export and wiring', () => {
  it('another entity sees nothing', async () => {
    const fixture = await setup(['profit_and_loss']);
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '1000.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '1000.00' },
    ]);
    const scopeB = await createSiblingEntity(fixture.world);
    current = scopeB;
    const statements = new StatementsService(
      harness.db,
      caller as never,
      audit,
      fixture.poster as never,
      fixture.examples,
    );
    const layouts = new ReportLayoutsService(harness.db, caller as never, audit);

    await expect(
      statements.profitAndLoss({ from: '2026-07-01', to: '2026-07-31' }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'report_layout_missing' } });
    expect(await layouts.list({})).toEqual([]);
  });

  it('an account added after activation shows in unmappedCodes', async () => {
    const fixture = await setup([]);
    const grouped = await withTx(harness.db, fixture.world.scope, fixture.world.user, (tx) =>
      tx
        .select({ code: glAccounts.code, type: glAccounts.type, isPostable: glAccounts.isPostable })
        .from(glAccounts)
        .where(scoped(fixture.world.scope).where(glAccounts)),
    );
    const groups = [
      { label: 'Assets', types: ['asset'], sign: 1 as const, total: false },
      { label: 'Liabilities', types: ['liability'], sign: -1 as const, total: true },
      { label: 'Equity', types: ['equity'], sign: -1 as const, total: true },
      {
        label: 'Profit not yet closed',
        types: ['income', 'expense'],
        sign: -1 as const,
        total: true,
      },
    ];
    const lines: SaveReportLayoutBody['lines'] = [];
    const totalLines: number[] = [];
    for (const group of groups) {
      const accounts = grouped.filter(
        (account) => account.isPostable && group.types.includes(account.type),
      );
      const shortCodes = accounts
        .filter((account) => account.code.length <= 20)
        .map((account) => account.code);
      if (shortCodes.length > 0) {
        const lineNo = lines.length + 1;
        lines.push({
          lineNo,
          label: group.label,
          parentLineNo: null,
          kind: 'accounts',
          selector: { codes: shortCodes },
          sign: group.sign,
        });
        if (group.total) totalLines.push(lineNo);
      }
      for (const account of accounts.filter((candidate) => candidate.code.length > 20)) {
        const prefix = account.code.slice(0, 18);
        const lineNo = lines.length + 1;
        lines.push({
          lineNo,
          label: `${group.label} ${account.code}`,
          parentLineNo: null,
          kind: 'accounts',
          selector: { codeFrom: prefix, codeTo: `${prefix}z` },
          sign: group.sign,
        });
        if (group.total) totalLines.push(lineNo);
      }
    }
    lines.push({
      lineNo: lines.length + 1,
      label: 'Total liabilities and equity',
      parentLineNo: null,
      kind: 'subtotal',
      selector: { lines: totalLines },
      sign: 1,
    });
    const draft = await fixture.layouts.create(
      { kind: 'balance_sheet', name: 'Code-selected balance sheet' },
      randomUUID(),
    );
    const saved = await fixture.layouts.save(
      draft.id,
      { expectedVersion: draft.version, name: draft.name, lines },
      randomUUID(),
    );
    await fixture.layouts.activate(draft.id, { expectedVersion: saved.version }, randomUUID());
    await addAccount(fixture.world, {
      code: '6000',
      name: 'New postable expense',
      type: 'expense',
      normalSide: 'debit',
      cashFlowTag: 'operating',
    });

    const dto = await fixture.statements.balanceSheet({ asOf: '2026-07-31' });
    expect(dto.unmappedCodes).toEqual(['6000']);
  });

  it('report GETs do not write export audit events', async () => {
    const fixture = await setup(['profit_and_loss', 'balance_sheet']);
    auditEvents.length = 0;
    await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    await fixture.statements.balanceSheet({ asOf: '2026-07-31' });

    expect(auditEvents).toEqual([]);
  });

  it('P&L and balance-sheet exports write gl.report.exported', async () => {
    const fixture = await setup(['profit_and_loss', 'balance_sheet']);
    auditEvents.length = 0;

    const profitAndLoss = await fixture.statements.exportProfitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    const balanceSheet = await fixture.statements.exportBalanceSheet({ asOf: '2026-07-31' });

    expect(auditEvents).toEqual([
      {
        action: 'gl.report.exported',
        entityType: 'report_layouts',
        entityId: profitAndLoss.layoutId,
        meta: { kind: 'profit_and_loss', from: '2026-07-01', to: '2026-07-31' },
      },
      {
        action: 'gl.report.exported',
        entityType: 'report_layouts',
        entityId: balanceSheet.layoutId,
        meta: { kind: 'balance_sheet', asOf: '2026-07-31' },
      },
    ]);
  });

  it('drillFrom is the fiscal year start for the balance sheet', async () => {
    const fixture = await setup(['balance_sheet']);
    await withTx(harness.db, fixture.world.scope, fixture.world.user, (tx) =>
      tx.insert(fiscalYears).values({
        ...fixture.world.scope,
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2027-07-16',
        createdBy: fixture.world.user.id,
      }),
    );

    const dto = await fixture.statements.balanceSheet({ asOf: '2026-09-30' });
    expect(dto.drillFrom).toBe('2026-07-17');
  });

  it('accountIds list every account a line picks', async () => {
    const fixture = await setup(['profit_and_loss']);
    const zeroIncomeId = await addAccount(fixture.world, {
      code: '4100',
      name: 'Sales without movement',
      type: 'income',
      normalSide: 'credit',
      cashFlowTag: 'operating',
    });
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '500.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '500.00' },
    ]);

    const dto = await fixture.statements.profitAndLoss({
      from: '2026-07-01',
      to: '2026-07-31',
    });
    const income = dto.lines[0]!;
    const chart = await withTx(harness.db, fixture.world.scope, fixture.world.user, (tx) =>
      tx
        .select({
          id: glAccounts.id,
          code: glAccounts.code,
          type: glAccounts.type,
          isPostable: glAccounts.isPostable,
        })
        .from(glAccounts)
        .where(scoped(fixture.world.scope).where(glAccounts)),
    );
    const pickedIncomeIds = chart
      .filter((account) => account.type === 'income' && account.isPostable)
      .map(({ id }) => id);

    expect([...income.accountIds].sort()).toEqual([...pickedIncomeIds].sort());
    expect(income.accountIds).toContain(fixture.accountIds.get('4000'));
    expect(income.accountIds).toContain(zeroIncomeId);
    expect(income.accounts.map((account) => account.id)).toEqual([fixture.accountIds.get('4000')]);
  });

  it('module registers the six Finance links and no group', async () => {
    const world = await harness.newWorld();
    current = world;
    const permissions = new Map(PERMISSIONS.map((permission) => [permission, {}]));
    const reportsCaller = {
      current: () => ({
        scope: world.scope,
        actor: world.user,
        principal: { status: 'active', grants: permissions },
      }),
    };
    const reports = new ReportsService(harness.db, reportsCaller as never, audit);
    new ReportsModule(reports).onModuleInit();
    const examples = new ExampleConfigRegistry();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: ReportsService, useValue: reports },
        { provide: ExampleConfigRegistry, useValue: examples },
      ],
    }).compile();
    const financeModule = Object.assign(Object.create(GlReportsModule.prototype), {
      reports: moduleRef.get(ReportsService),
      examples: moduleRef.get(ExampleConfigRegistry),
    }) as { reports: ReportsService; examples: ExampleConfigRegistry; onModuleInit?: () => void };
    expect(financeModule.onModuleInit).toBeTypeOf('function');
    financeModule.onModuleInit?.();

    const links = reports.list().filter((item) => item.group === 'finance');
    expect(links.map(({ key, definition }) => ({ key, definition }))).toEqual(
      expect.arrayContaining([
        {
          key: 'trial_balance',
          definition: 'Debit and credit totals of every ledger account in a period.',
        },
        { key: 'profit_and_loss', definition: 'Income and expenses of a period.' },
        { key: 'balance_sheet', definition: 'Assets, liabilities and equity on a date.' },
        { key: 'tds_registers', definition: 'Tax deducted at source, by period and by party.' },
        { key: 'cash_flow', definition: 'Cash in and cash out of a period.' },
        { key: 'project_profitability', definition: 'Income and cost of each project.' },
      ]),
    );
    expect(links).toHaveLength(6);
    expect(() =>
      reports.registerGroup({ key: 'finance', heading: 'Finance', order: 60 }),
    ).not.toThrow();
    await moduleRef.close();
  });

  it('routes carry one permission marker; the example source is registered', async () => {
    const routes = [
      ['profitAndLoss', 'gl.report.read'],
      ['balanceSheet', 'gl.report.read'],
      ['exportProfitAndLoss', 'gl.report.read'],
      ['exportBalanceSheet', 'gl.report.read'],
      ['listLayouts', 'gl.report.read'],
      ['getLayout', 'gl.report.read'],
      ['createLayout', 'settings.finance.write'],
      ['saveLayout', 'settings.finance.write'],
      ['activateLayout', 'settings.finance.write'],
    ] as const;
    const prototype = StatementsController.prototype as unknown as Record<string, unknown>;
    for (const [method, permission] of routes) {
      const handler = prototype[method];
      if (typeof handler !== 'function') throw new Error(`Missing route handler ${method}`);
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe(permission);
    }

    const examples = new ExampleConfigRegistry();
    const world = await harness.newWorld();
    current = world;
    const permissions = new Map(PERMISSIONS.map((permission) => [permission, {}]));
    const reports = new ReportsService(
      harness.db,
      {
        current: () => ({
          scope: world.scope,
          actor: world.user,
          principal: { status: 'active', grants: permissions },
        }),
      } as never,
      audit,
    );
    const financeModule = Object.assign(Object.create(GlReportsModule.prototype), {
      reports,
      examples,
    }) as { reports: ReportsService; examples: ExampleConfigRegistry; onModuleInit?: () => void };
    financeModule.onModuleInit?.();
    expect(examples.sources()).toEqual([
      expect.objectContaining({ table: 'report_layouts', area: 'statements' }),
    ]);
  });
});

async function setup(kinds: readonly ReportLayoutKind[]): Promise<StatementFixture> {
  const world = await harness.newWorld();
  await harness.seedBooks(world, { state: 'trial', generation: 1 });
  current = world;
  const accountIds = await seedChart(world);
  const examples = new ExampleConfigRegistry();
  examples.register(reportLayoutsExampleSource);
  const poster = { unpostedCount: () => Promise.resolve(0) };
  const layouts = new ReportLayoutsService(harness.db, caller as never, audit);
  for (const kind of kinds) {
    const layout = await layouts.create({ kind, name: `F26 ${kind}` }, randomUUID());
    await layouts.activate(layout.id, { expectedVersion: layout.version }, randomUUID());
  }
  return {
    world,
    statements: new StatementsService(
      harness.db,
      caller as never,
      audit,
      poster as never,
      examples,
    ),
    layouts,
    examples,
    accountIds,
    poster,
  };
}

async function seedChart(world: World): Promise<ReadonlyMap<string, string>> {
  const chart = [
    { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', cashFlowTag: 'cash' },
    {
      code: '1500',
      name: 'Equipment',
      type: 'asset',
      normalSide: 'debit',
      cashFlowTag: 'investing',
    },
    { code: '2000', name: 'Payables', type: 'liability', normalSide: 'credit', cashFlowTag: null },
    {
      code: '3000',
      name: 'Capital',
      type: 'equity',
      normalSide: 'credit',
      cashFlowTag: 'financing',
    },
    { code: '4000', name: 'Sales', type: 'income', normalSide: 'credit', cashFlowTag: 'operating' },
    { code: '5000', name: 'Rent', type: 'expense', normalSide: 'debit', cashFlowTag: 'operating' },
  ] as const;
  return withTx(harness.db, world.scope, world.user, async (tx) => {
    const rows = await tx
      .insert(glAccounts)
      .values(chart.map((row) => ({ ...world.scope, ...row, effectiveFrom: '2000-01-01' })))
      .returning({ id: glAccounts.id, code: glAccounts.code });
    return new Map(rows.map(({ id, code }) => [code, id]));
  });
}

async function journal(
  world: World,
  accountingDate: string,
  lines: readonly FixtureLine[],
  generation = 1,
): Promise<void> {
  await withTx(harness.db, world.scope, world.user, async (tx) => {
    const accounts = await tx
      .select({ id: glAccounts.id, code: glAccounts.code })
      .from(glAccounts)
      .where(scoped(world.scope).where(glAccounts));
    const accountByCode = new Map(accounts.map(({ id, code }) => [code, id]));
    const sourceId = randomUUID();
    const [event] = await tx
      .insert(postingEvents)
      .values({
        ...world.scope,
        sourceType: 'statement_fixture',
        sourceId,
        event: 'statement_fixture',
        createdBy: world.user.id,
        schemaVersion: 2,
        accountingDate,
      })
      .returning({ id: postingEvents.id });
    if (!event) throw new Error('statement fixture event was not created');
    const total = moneyToString(
      lines.reduce((sum, line) => sum.plus(parseMoney(line.debit)), new Dec(0)),
    );
    const [header] = await tx
      .insert(journals)
      .values({
        ...world.scope,
        generation,
        postingEventId: event.id,
        revision: 1,
        accountingDate,
        documentDate: accountingDate,
        journalType: 'system',
        sourceType: 'statement_fixture',
        sourceId,
        totalNpr: total,
        postedBy: world.user.id,
      })
      .returning({ id: journals.id });
    if (!header) throw new Error('statement fixture journal was not created');
    await tx.insert(journalLines).values(
      lines.map((line, index) => {
        const glAccountId = accountByCode.get(line.code);
        if (!glAccountId) throw new Error(`statement fixture account ${line.code} is missing`);
        return {
          ...world.scope,
          journalId: header.id,
          lineNo: index + 1,
          glAccountId,
          debitNpr: line.debit,
          creditNpr: line.credit,
          currency: 'NPR',
          amount: line.debit === '0.00' ? line.credit : line.debit,
          fxRate: '1.000000',
          accountingDate,
          generation,
          ...(line.projectId === undefined ? {} : { projectId: line.projectId }),
        };
      }),
    );
  });
}

async function createProject(world: World): Promise<string> {
  const [row] = await withTx(harness.db, world.scope, world.user, (tx) =>
    tx
      .insert(projects)
      .values({
        ...world.scope,
        code: `F26-${randomUUID().slice(0, 8)}`,
        name: 'Statement filter project',
        origin: 'manual',
        type: 'service',
        manualReason: 'Statement filter fixture',
        projectManagerUserId: world.user.id,
        createdBy: world.user.id,
      })
      .returning({ id: projects.id }),
  );
  if (!row) throw new Error('statement fixture project was not created');
  return row.id;
}

async function addAccount(
  world: World,
  account: {
    code: string;
    name: string;
    type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
    normalSide: 'debit' | 'credit';
    cashFlowTag: 'operating' | 'investing' | 'financing' | 'cash' | null;
  },
): Promise<string> {
  const [row] = await withTx(harness.db, world.scope, world.user, (tx) =>
    tx
      .insert(glAccounts)
      .values({ ...world.scope, ...account, effectiveFrom: '2000-01-01' })
      .returning({ id: glAccounts.id }),
  );
  if (!row) throw new Error(`statement fixture account ${account.code} was not created`);
  return row.id;
}

async function createSiblingEntity(world: World): Promise<World> {
  const organizationId = randomUUID();
  const code = `F26-${randomUUID().slice(0, 8)}`;
  const client = await harness.ownerPool.connect();
  try {
    await client.query('BEGIN');
    const context = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:f26-sibling-entity',
      'bos.correlation_id': `f26-sibling:${randomUUID()}`,
      'bos.ip': '',
      'bos.user_agent': '',
      'bos.tenant_id': world.scope.tenantId,
      'bos.organization_id': organizationId,
    };
    for (const [key, value] of Object.entries(context)) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    await client.query(
      `INSERT INTO app.organizations
         (id, tenant_id, organization_id, code, name, legal_name, is_default)
       VALUES ($1, $2, $1, $3, 'F26 scope B', 'F26 scope B', false)`,
      [organizationId, world.scope.tenantId, code],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return {
    ...world,
    scope: { tenantId: world.scope.tenantId, organizationId },
  };
}

async function seedThreeMonths(world: World): Promise<void> {
  const entries: readonly [string, FixtureLine[]][] = [
    [
      '2026-06-02',
      [
        { code: '1000', debit: '800.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '800.00' },
      ],
    ],
    [
      '2026-06-20',
      [
        { code: '5000', debit: '300.00', credit: '0.00' },
        { code: '1000', debit: '0.00', credit: '300.00' },
      ],
    ],
    [
      '2026-07-05',
      [
        { code: '1000', debit: '1000.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '1000.00' },
      ],
    ],
    [
      '2026-07-20',
      [
        { code: '5000', debit: '400.00', credit: '0.00' },
        { code: '1000', debit: '0.00', credit: '400.00' },
      ],
    ],
    [
      '2026-08-02',
      [
        { code: '1000', debit: '500.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '500.00' },
      ],
    ],
    [
      '2026-08-20',
      [
        { code: '5000', debit: '100.00', credit: '0.00' },
        { code: '1000', debit: '0.00', credit: '100.00' },
      ],
    ],
  ];
  for (const [date, lines] of entries) await journal(world, date, lines);
}

async function createStatementsSignoff(world: World, layoutId: string): Promise<string> {
  return withTx(harness.db, world.scope, systemActor('f26-statements-test'), async (tx) => {
    const [document] = await tx
      .insert(documents)
      .values({
        ...world.scope,
        ownerType: 'adviser_signoff',
        ownerId: world.scope.organizationId,
        createdBy: world.user.id,
      })
      .returning({ id: documents.id });
    if (!document) throw new Error('statements sign-off document was not created');
    const [signoff] = await tx
      .insert(adviserSignoffs)
      .values({
        ...world.scope,
        area: 'statements',
        adviserName: 'F26 test adviser',
        signedOn: '2026-12-01',
        documentId: document.id,
        covers: [{ table: 'report_layouts', ids: [layoutId] }],
        recordedBy: world.user.id,
      })
      .returning({ id: adviserSignoffs.id });
    if (!signoff) throw new Error('statements sign-off was not created');
    return signoff.id;
  });
}
