import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type GlStatementQuery } from '@bos/contracts';
import { glAccounts, journalLines, journals, postingEvents, scoped } from '@bos/db';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';
import { drizzle } from 'drizzle-orm/node-postgres';
import { BadRequestException, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { withTx, type TxScope } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { CashFlowController } from './cash-flow.controller';
import { CashFlowService } from './cash-flow.service';
import { FINANCE_REPORT_LINKS } from './finance-report-definitions';
import { GlReportsModule } from './gl-reports.module';
import { reportLayoutsExampleSource, ReportLayoutsService } from './report-layouts.service';
import { StatementsService } from './statements.service';

type FixtureLine = { code: string; debit: string; credit: string };
type AuditEvent = { action: string; entityType: string; entityId: string; meta?: unknown };
type Fixture = {
  world: World;
  accountIds: ReadonlyMap<string, string>;
  service: CashFlowService;
};

let harness: LoaderHarness;
let current: World;
const principal = {
  status: 'active' as const,
  get grants() {
    return new Map(PERMISSIONS.map((permission) => [permission, {}]));
  },
};
const caller = {
  current: () => ({ scope: current.scope, actor: current.user, principal }),
};
const auditEvents: AuditEvent[] = [];
const audit = {
  record: (_tx: unknown, entry: AuditEvent) => {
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

describe('cash flow figures', () => {
  it('net change in cash equals the movement on cash accounts', async () => {
    const fixture = await setup();
    await seedCashFlowMonth(fixture.world);

    const dto = await fixture.service.cashFlow({ from: '2026-07-01', to: '2026-07-31' });
    const amounts = new Map(dto.lines.map(({ lineNo, amountNpr }) => [lineNo, amountNpr]));

    expect(amounts.get(6)).toBe('50000.00');
    expect(amounts.get(7)).toBe('50000.00');
  });

  it('indirect method groups operating, investing and financing by account tags', async () => {
    const fixture = await setup();
    await seedCashFlowMonth(fixture.world);

    const dto = await fixture.service.cashFlow({ from: '2026-07-01', to: '2026-07-31' });
    const amounts = new Map(dto.lines.map(({ lineNo, amountNpr }) => [lineNo, amountNpr]));

    expect([1, 2, 3, 4, 5].map((lineNo) => amounts.get(lineNo))).toEqual([
      '8000.00',
      '0.00',
      '8000.00',
      '-8000.00',
      '50000.00',
    ]);
  });

  it('comparison fills compareNpr', async () => {
    const fixture = await setup();
    await journal(fixture.world, '2026-08-05', [
      { code: '5000', debit: '2000.00', credit: '0.00' },
      { code: '1000', debit: '0.00', credit: '2000.00' },
    ]);

    const query = {
      from: '2026-07-01',
      to: '2026-07-31',
      compareFrom: '2026-08-01',
      compareTo: '2026-08-31',
    } satisfies GlStatementQuery;
    const dto = await fixture.service.cashFlow(query);

    expect(dto.lines.find((line) => line.lineNo === 7)?.compareNpr).toBe('-2000.00');
  });

  it('refuses dimension filters and reports a missing layout', async () => {
    const fixture = await setup();
    const dimensionQuery = {
      from: '2026-07-01',
      to: '2026-07-31',
      projectId: randomUUID(),
    } satisfies GlStatementQuery;
    await expect(fixture.service.cashFlow(dimensionQuery)).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request' },
    });

    const withoutLayout = await setup(false);
    await expect(
      withoutLayout.service.cashFlow({ from: '2026-07-01', to: '2026-07-31' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'report_layout_missing' },
    });
  });
});

describe('cash flow scope, export and wiring', () => {
  it('another entity sees no report layout', async () => {
    const fixture = await setup();
    await seedCashFlowMonth(fixture.world);
    current = await createSiblingEntity(fixture.world);
    const service = new CashFlowService(
      harness.db,
      caller as never,
      new StatementsService(
        harness.db,
        caller as never,
        audit,
        { unpostedCount: () => Promise.resolve(0) } as never,
        new ExampleConfigRegistry(),
      ),
    );

    await expect(service.cashFlow({ from: '2026-07-01', to: '2026-07-31' })).rejects.toMatchObject({
      status: 409,
      response: { code: 'report_layout_missing' },
    });
  });

  it('the reports hub lists both F27 reports with definitions', async () => {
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
    const financeModule = Object.assign(Object.create(GlReportsModule.prototype), {
      reports,
      examples,
    }) as { reports: ReportsService; examples: ExampleConfigRegistry; onModuleInit?: () => void };
    financeModule.onModuleInit?.();

    const links = reports.list().filter((item) => item.group === 'finance');
    expect(links.map(({ key, definition }) => ({ key, definition }))).toEqual(
      expect.arrayContaining(
        FINANCE_REPORT_LINKS.filter(({ key }) =>
          ['cash_flow', 'project_profitability'].includes(key),
        ).map(({ key, definition }) => ({ key, definition })),
      ),
    );
    expect(links).toHaveLength(6);
    expect(() =>
      reports.registerGroup({ key: 'finance', heading: 'Finance', order: 60 }),
    ).not.toThrow();
  });

  it('GET routes are read-only and POST export routes audit the cash flow', async () => {
    const routes = [
      [CashFlowController.prototype.cashFlow, 'reports/cash-flow', RequestMethod.GET],
      [CashFlowController.prototype.exportCashFlow, 'reports/cash-flow/export', RequestMethod.POST],
      [
        CashFlowController.prototype.projectProfitability,
        'reports/project-profitability',
        RequestMethod.GET,
      ],
      [
        CashFlowController.prototype.exportProjectProfitability,
        'reports/project-profitability/export',
        RequestMethod.POST,
      ],
    ] as const;
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('gl.report.read');
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      if (method === RequestMethod.POST)
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    }

    const fixture = await setup();
    auditEvents.length = 0;
    await fixture.service.cashFlow({ from: '2026-07-01', to: '2026-07-31' });
    expect(auditEvents).toEqual([]);

    const dto = await fixture.service.exportCashFlow({ from: '2026-07-01', to: '2026-07-31' });
    expect(auditEvents).toEqual([
      {
        action: 'gl.report.exported',
        entityType: 'report_layouts',
        entityId: dto.layoutId,
        meta: { kind: 'cash_flow', from: '2026-07-01', to: '2026-07-31' },
      },
    ]);
  });

  it('both GET report routes reject the former export flag', () => {
    const controller = new CashFlowController({} as never, {} as never);
    expect(() =>
      controller.cashFlow({ from: '2026-07-01', to: '2026-07-31', export: '1' }),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.projectProfitability({ from: '2026-07-01', to: '2026-07-31', export: '1' }),
    ).toThrow(BadRequestException);
  });
});

async function setup(withLayout = true): Promise<Fixture> {
  const world = await harness.newWorld();
  await harness.seedBooks(world, { state: 'trial', generation: 1 });
  current = world;
  const accountIds = await seedChart(world);
  const examples = new ExampleConfigRegistry();
  examples.register(reportLayoutsExampleSource);
  const poster = { unpostedCount: () => Promise.resolve(0) };
  const layouts = new ReportLayoutsService(harness.db, caller as never, audit);
  if (withLayout) {
    const layout = await layouts.create({ kind: 'cash_flow', name: 'F27 cash flow' }, randomUUID());
    await layouts.activate(layout.id, { expectedVersion: layout.version }, randomUUID());
  }
  const statements = new StatementsService(
    harness.db,
    caller as never,
    audit,
    poster as never,
    examples,
  );

  return {
    world,
    accountIds,
    service: new CashFlowService(harness.db, caller as never, statements),
  };
}

async function seedChart(world: World): Promise<ReadonlyMap<string, string>> {
  const chart = [
    { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', cashFlowTag: 'cash' },
    { code: '1100', name: 'Receivables', type: 'asset', normalSide: 'debit', cashFlowTag: null },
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

async function seedCashFlowMonth(world: World): Promise<void> {
  const entries: readonly [string, FixtureLine[]][] = [
    [
      '2026-07-03',
      [
        { code: '1000', debit: '50000.00', credit: '0.00' },
        { code: '3000', debit: '0.00', credit: '50000.00' },
      ],
    ],
    [
      '2026-07-05',
      [
        { code: '1100', debit: '10000.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '10000.00' },
      ],
    ],
    [
      '2026-07-07',
      [
        { code: '1000', debit: '5000.00', credit: '0.00' },
        { code: '1100', debit: '0.00', credit: '5000.00' },
      ],
    ],
    [
      '2026-07-09',
      [
        { code: '5000', debit: '2000.00', credit: '0.00' },
        { code: '1000', debit: '0.00', credit: '2000.00' },
      ],
    ],
    [
      '2026-07-11',
      [
        { code: '1500', debit: '8000.00', credit: '0.00' },
        { code: '2000', debit: '0.00', credit: '8000.00' },
      ],
    ],
    [
      '2026-07-13',
      [
        { code: '2000', debit: '3000.00', credit: '0.00' },
        { code: '1000', debit: '0.00', credit: '3000.00' },
      ],
    ],
  ];
  for (const [date, lines] of entries) await journal(world, date, lines);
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
    if (!event) throw new Error('cash flow fixture event was not created');
    const totalNpr = moneyToString(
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
        totalNpr,
        postedBy: world.user.id,
      })
      .returning({ id: journals.id });
    if (!header) throw new Error('cash flow fixture journal was not created');
    await tx.insert(journalLines).values(
      lines.map((line, index) => {
        const glAccountId = accountByCode.get(line.code);
        if (!glAccountId) throw new Error(`cash flow fixture account ${line.code} is missing`);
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
        };
      }),
    );
  });
}

async function createSiblingEntity(world: World): Promise<World> {
  const organizationId = randomUUID();
  const code = `F27-${randomUUID().slice(0, 8)}`;
  const client = await harness.ownerPool.connect();
  try {
    await client.query('BEGIN');
    const context: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:f27-sibling-entity',
      'bos.correlation_id': `f27-sibling:${randomUUID()}`,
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
       VALUES ($1, $2, $1, $3, 'F27 scope B', 'F27 scope B', false)`,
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
    scope: { tenantId: world.scope.tenantId, organizationId } satisfies TxScope,
  };
}
