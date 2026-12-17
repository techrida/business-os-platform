import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type GlStatementQuery } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { BadRequestException, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { CashFlowController } from './cash-flow.controller';
import { CashFlowService } from './cash-flow.service';
import { FINANCE_REPORT_LINKS } from './finance-report-definitions';
import { GlReportsModule } from './gl-reports.module';
import { StatementsService } from './statements.service';
import {
  createReportCaller,
  createSiblingEntity as createSibling,
  insertReportJournal,
  setupStatementFixture,
  type ReportFixtureLine as FixtureLine,
} from './test/harness';

type Fixture = {
  world: World;
  accountIds: ReadonlyMap<string, string>;
  service: CashFlowService;
};

let harness: LoaderHarness;
let current: World;
const { caller, audit, auditEvents } = createReportCaller(() => current, { allPermissions: true });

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
  const base = await setupStatementFixture(
    harness,
    (w) => {
      current = w;
    },
    caller,
    audit,
    withLayout ? ['cash_flow'] : [],
    { includeReceivables: true, layoutPrefix: 'F27' },
  );
  return {
    world: base.world,
    accountIds: base.accountIds,
    service: new CashFlowService(harness.db, caller as never, base.statements),
  };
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

const journal = (
  world: World,
  accountingDate: string,
  lines: readonly FixtureLine[],
  generation = 1,
) => insertReportJournal(harness.db, world, accountingDate, lines, generation);

const createSiblingEntity = (world: World) => createSibling(harness, world, 'F27');
