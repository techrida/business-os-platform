import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type AccessScope, type Permission } from '@bos/contracts';
import {
  createStaffUser,
  employeeCostRates,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  projects,
  scoped,
  timesheetEntries,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { ProjectProfitabilityService } from './project-profitability.service';
import { reportLayoutsExampleSource } from './report-layouts.service';
import { StatementsService } from './statements.service';

type FixtureLine = { code: string; debit: string; credit: string; projectId?: string };
type AuditEvent = { action: string; entityType: string; entityId: string; meta?: unknown };
type Fixture = { world: World; service: ProjectProfitabilityService };
type Principal = { status: 'active'; grants: ReadonlyMap<Permission, AccessScope> };

let harness: LoaderHarness;
let current: World;
let currentPrincipal: Principal;
const allPermissions = new Map<Permission, AccessScope>(
  PERMISSIONS.map((permission): [Permission, AccessScope] => [permission, 'all']),
);
const withCostPermission: Principal = { status: 'active', grants: allPermissions };
const withoutCostPermission: Principal = {
  status: 'active',
  grants: new Map([...allPermissions].filter(([permission]) => permission !== 'project.cost.read')),
};
const caller = {
  current: () => ({ scope: current.scope, actor: current.user, principal: currentPrincipal }),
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

describe('project profitability figures', () => {
  it("revenue and cost equal the project's ledger lines", async () => {
    const fixture = await setup();
    const projectId = await createProject(fixture.world, 'Project P');
    await journal(fixture.world, '2026-07-05', [
      { code: '1000', debit: '1000.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '1000.00', projectId },
    ]);
    await journal(fixture.world, '2026-07-06', [
      { code: '4000', debit: '100.00', credit: '0.00', projectId },
      { code: '1000', debit: '0.00', credit: '100.00' },
    ]);
    await journal(fixture.world, '2026-07-08', [
      { code: '5000', debit: '300.00', credit: '0.00', projectId },
      { code: '1000', debit: '0.00', credit: '300.00' },
    ]);
    await journal(fixture.world, '2026-07-09', [
      { code: '5000', debit: '33.33', credit: '0.00', projectId },
      { code: '1000', debit: '0.00', credit: '33.33' },
    ]);
    await journal(fixture.world, '2026-07-12', [
      { code: '1000', debit: '700.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '700.00' },
    ]);
    await journal(fixture.world, '2026-06-30', [
      { code: '1000', debit: '500.00', credit: '0.00' },
      { code: '4000', debit: '0.00', credit: '500.00', projectId },
    ]);
    await journal(
      fixture.world,
      '2026-07-14',
      [
        { code: '1000', debit: '400.00', credit: '0.00' },
        { code: '4000', debit: '0.00', credit: '400.00', projectId },
      ],
      2,
    );

    const dto = await fixture.service.report({ from: '2026-07-01', to: '2026-07-31' });

    expect(dto.rows).toEqual([
      expect.objectContaining({
        projectId,
        projectName: 'Project P',
        revenueNpr: '900.00',
        directCostNpr: '333.33',
        marginNpr: '566.67',
        marginPct: '62.96',
      }),
    ]);
    expect(dto).toMatchObject({
      totalRevenueNpr: '900.00',
      totalDirectCostNpr: '333.33',
      totalMarginNpr: '566.67',
    });
  });

  it('project filter keeps one project and an unknown project is 404', async () => {
    const fixture = await setup();
    const projectP = await createProject(fixture.world, 'Project P');
    const projectQ = await createProject(fixture.world, 'Project Q');
    await seedRevenue(fixture.world, projectP, '100.00');
    await seedRevenue(fixture.world, projectQ, '200.00');

    const dto = await fixture.service.report({
      from: '2026-07-01',
      to: '2026-07-31',
      projectId: projectP,
    });

    expect(dto.rows.map((row) => row.projectId)).toEqual([projectP]);
    await expect(
      fixture.service.report({
        from: '2026-07-01',
        to: '2026-07-31',
        projectId: randomUUID(),
      }),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Project not found' },
    });
  });

  it('approved timesheet cost is a per-currency memo and does not change margin', async () => {
    const fixture = await setup();
    const projectId = await createProject(fixture.world, 'Project P');
    const timeOnlyProjectId = await createProject(fixture.world, 'Project T');
    await seedRevenue(fixture.world, projectId, '3000.00');
    await seedExpense(fixture.world, projectId, '1000.00');
    const workers = await createCostWorkers(fixture.world);
    await seedTimesheetEntry(fixture.world, projectId, workers.npr.userId, workers.npr.rateId, {
      workDate: '2026-07-10',
      hours: '1.00',
      cost: '1200.00',
      currency: 'NPR',
    });
    await seedTimesheetEntry(fixture.world, projectId, workers.npr.userId, workers.npr.rateId, {
      workDate: '2026-07-12',
      hours: '0.25',
      cost: '300.00',
      currency: 'NPR',
    });
    await seedTimesheetEntry(fixture.world, projectId, workers.usd.userId, workers.usd.rateId, {
      workDate: '2026-07-15',
      hours: '1.00',
      cost: '15.00',
      currency: 'USD',
    });
    await seedTimesheetEntry(fixture.world, projectId, workers.npr.userId, workers.npr.rateId, {
      workDate: '2026-06-30',
      hours: '1.00',
      cost: '1200.00',
      currency: 'NPR',
    });
    await seedTimesheetEntry(
      fixture.world,
      timeOnlyProjectId,
      workers.npr.userId,
      workers.npr.rateId,
      {
        workDate: '2026-07-20',
        hours: '0.42',
        cost: '504.00',
        currency: 'NPR',
      },
    );
    await seedTimesheetEntry(fixture.world, projectId, workers.npr.userId, workers.npr.rateId, {
      workDate: '2026-07-21',
      hours: '1.00',
      status: 'submitted',
    });

    const dto = await fixture.service.report({ from: '2026-07-01', to: '2026-07-31' });
    const project = dto.rows.find((row) => row.projectId === projectId);
    const timeOnly = dto.rows.find((row) => row.projectId === timeOnlyProjectId);

    expect(dto.timesheetCostVisible).toBe(true);
    expect(project).toMatchObject({
      revenueNpr: '3000.00',
      directCostNpr: '1000.00',
      marginNpr: '2000.00',
      timesheetCost: [
        { currency: 'NPR', amount: '1500.00' },
        { currency: 'USD', amount: '15.00' },
      ],
    });
    expect(timeOnly).toMatchObject({
      revenueNpr: '0.00',
      directCostNpr: '0.00',
      marginNpr: '0.00',
      timesheetCost: [{ currency: 'NPR', amount: '504.00' }],
    });
  });

  it('hides the memo and projects with timesheet cost only from callers without cost access', async () => {
    const fixture = await setup(withoutCostPermission);
    const projectId = await createProject(fixture.world, 'Project P');
    const timeOnlyProjectId = await createProject(fixture.world, 'Project T');
    await seedRevenue(fixture.world, projectId, '2000.00');
    const workers = await createCostWorkers(fixture.world);
    await seedTimesheetEntry(fixture.world, projectId, workers.npr.userId, workers.npr.rateId, {
      workDate: '2026-07-10',
      hours: '0.42',
      cost: '504.00',
      currency: 'NPR',
    });
    await seedTimesheetEntry(
      fixture.world,
      timeOnlyProjectId,
      workers.npr.userId,
      workers.npr.rateId,
      {
        workDate: '2026-07-20',
        hours: '0.42',
        cost: '504.00',
        currency: 'NPR',
      },
    );

    const dto = await fixture.service.report({ from: '2026-07-01', to: '2026-07-31' });

    expect(dto.timesheetCostVisible).toBe(false);
    expect(dto.rows.map((row) => row.projectId)).toEqual([projectId]);
    expect(dto.rows[0]?.timesheetCost).toBeNull();
  });
});

describe('project profitability scope and export', () => {
  it('another entity sees no project rows', async () => {
    const fixture = await setup();
    const projectId = await createProject(fixture.world, 'Project A');
    await seedRevenue(fixture.world, projectId, '100.00');
    current = await createSiblingEntity(fixture.world);

    const dto = await fixture.service.report({ from: '2026-07-01', to: '2026-07-31' });

    expect(dto.rows).toEqual([]);
    expect(dto.totalRevenueNpr).toBe('0.00');
    expect(dto.totalDirectCostNpr).toBe('0.00');
    expect(dto.totalMarginNpr).toBe('0.00');
  });

  it('GET stays read-only and POST export records the audit event', async () => {
    const fixture = await setup();
    auditEvents.length = 0;

    await fixture.service.report({ from: '2026-07-01', to: '2026-07-31' });
    expect(auditEvents).toEqual([]);

    await fixture.service.exportReport({ from: '2026-07-01', to: '2026-07-31' });
    expect(auditEvents).toEqual([
      {
        action: 'gl.report.exported',
        entityType: 'report_layouts',
        entityId: fixture.world.scope.organizationId,
        meta: {
          kind: 'project_profitability',
          from: '2026-07-01',
          to: '2026-07-31',
          projectId: '',
        },
      },
    ]);
  });
});

async function setup(principal: Principal = withCostPermission): Promise<Fixture> {
  const world = await harness.newWorld();
  await harness.seedBooks(world, { state: 'trial', generation: 1 });
  current = world;
  currentPrincipal = principal;
  await seedChart(world);
  const examples = new ExampleConfigRegistry();
  examples.register(reportLayoutsExampleSource);
  const poster = { unpostedCount: () => Promise.resolve(0) };
  const statements = new StatementsService(
    harness.db,
    caller as never,
    audit,
    poster as never,
    examples,
  );
  return {
    world,
    service: new ProjectProfitabilityService(
      harness.db,
      caller as never,
      statements,
      poster as never,
      examples,
    ),
  };
}

async function seedChart(world: World): Promise<void> {
  const chart = [
    { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit' },
    { code: '4000', name: 'Sales', type: 'income', normalSide: 'credit' },
    { code: '5000', name: 'Rent', type: 'expense', normalSide: 'debit' },
  ] as const;
  await withTx(harness.db, world.scope, world.user, async (tx) => {
    await tx
      .insert(glAccounts)
      .values(chart.map((row) => ({ ...world.scope, ...row, effectiveFrom: '2000-01-01' })));
  });
}

async function createProject(world: World, name: string): Promise<string> {
  const [row] = await withTx(harness.db, world.scope, world.user, async (tx) =>
    tx
      .insert(projects)
      .values({
        ...world.scope,
        code: `F27-${randomUUID().slice(0, 8)}`,
        name,
        origin: 'manual',
        type: 'service',
        manualReason: 'Project profitability fixture',
        projectManagerUserId: world.user.id,
        createdBy: world.user.id,
      })
      .returning({ id: projects.id }),
  );
  if (!row) throw new Error('project profitability fixture project was not created');
  return row.id;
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
        sourceType: 'project_profitability_fixture',
        sourceId,
        event: 'project_profitability_fixture',
        createdBy: world.user.id,
        schemaVersion: 2,
        accountingDate,
      })
      .returning({ id: postingEvents.id });
    if (!event) throw new Error('project profitability fixture event was not created');
    const totalNpr = lines.reduce((total, line) => total + Number(line.debit), 0).toFixed(2);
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
        sourceType: 'project_profitability_fixture',
        sourceId,
        totalNpr,
        postedBy: world.user.id,
      })
      .returning({ id: journals.id });
    if (!header) throw new Error('project profitability fixture journal was not created');
    await tx.insert(journalLines).values(
      lines.map((line, index) => {
        const glAccountId = accountByCode.get(line.code);
        if (!glAccountId) throw new Error(`project profitability account ${line.code} is missing`);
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

async function seedRevenue(world: World, projectId: string, revenue: string): Promise<void> {
  await journal(world, '2026-07-10', [
    { code: '1000', debit: revenue, credit: '0.00' },
    { code: '4000', debit: '0.00', credit: revenue, projectId },
  ]);
}

async function seedExpense(world: World, projectId: string, cost: string): Promise<void> {
  await journal(world, '2026-07-11', [
    { code: '5000', debit: cost, credit: '0.00', projectId },
    { code: '1000', debit: '0.00', credit: cost },
  ]);
}

async function createCostWorkers(world: World): Promise<{
  npr: { userId: string; rateId: string };
  usd: { userId: string; rateId: string };
}> {
  const nprUserId = (
    await createStaffUser(harness.appPool, {
      ...world.scope,
      idpOrgId: world.idpOrgId,
    })
  ).userId;
  const usdUserId = (
    await createStaffUser(harness.appPool, {
      ...world.scope,
      idpOrgId: world.idpOrgId,
    })
  ).userId;
  const nprRateId = await createCostRate(world, nprUserId, 'NPR', '1200.000000');
  const usdRateId = await createCostRate(world, usdUserId, 'USD', '15.000000');
  return {
    npr: { userId: nprUserId, rateId: nprRateId },
    usd: { userId: usdUserId, rateId: usdRateId },
  };
}

async function createCostRate(
  world: World,
  userId: string,
  currency: 'NPR' | 'USD',
  hourlyRate: string,
): Promise<string> {
  const [rate] = await withTx(
    harness.db,
    world.scope,
    systemActor('f27-project-profitability-test'),
    async (tx) =>
      tx
        .insert(employeeCostRates)
        .values({
          ...world.scope,
          userId,
          effectiveFrom: '2026-01-01',
          currency,
          hourlyRate,
        })
        .returning({ id: employeeCostRates.id }),
  );
  if (!rate) throw new Error('project profitability cost rate was not created');
  return rate.id;
}

async function seedTimesheetEntry(
  world: World,
  projectId: string,
  userId: string,
  costRateId: string,
  input: {
    workDate: string;
    hours: string;
    cost?: string;
    currency?: 'NPR' | 'USD';
    status?: 'approved' | 'submitted';
  },
): Promise<void> {
  const id = randomUUID();
  const actor = systemActor('f27-project-profitability-test');
  await withTx(harness.db, world.scope, actor, async (tx) => {
    await tx.insert(timesheetEntries).values({
      ...world.scope,
      id,
      userId,
      projectId,
      workDate: input.workDate,
      unit: 'hours',
      quantity: input.hours,
      hours: input.hours,
      billable: false,
      description: 'Project report fixture',
    });
    await tx
      .update(timesheetEntries)
      .set({ status: 'submitted', submittedAt: new Date() })
      .where(eq(timesheetEntries.id, id));
    if (input.status === 'submitted') return;

    await tx
      .update(timesheetEntries)
      .set({
        status: 'line_manager_approved',
        lineManagerApprovedAt: new Date(),
        lineManagerApprovedBy: world.user.id,
      })
      .where(eq(timesheetEntries.id, id));
    const [rate] = await tx
      .select({ hourlyRate: employeeCostRates.hourlyRate })
      .from(employeeCostRates)
      .where(scoped(world.scope).where(employeeCostRates, eq(employeeCostRates.id, costRateId)))
      .limit(1);
    if (!rate) throw new Error('project profitability fixture cost rate was not found');
    await tx
      .update(timesheetEntries)
      .set({
        status: 'approved',
        approvedAt: new Date(),
        approvedBy: world.verifierUserId,
        costRateId,
        frozenCostRate: rate.hourlyRate,
        computedCost: input.cost,
        costCurrency: input.currency,
      })
      .where(eq(timesheetEntries.id, id));
  });
}

async function createSiblingEntity(world: World): Promise<World> {
  const organizationId = randomUUID();
  const code = `F27-${randomUUID().slice(0, 8)}`;
  const client = await harness.ownerPool.connect();
  try {
    await client.query('BEGIN');
    const context = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:f27-project-profitability-sibling',
      'bos.correlation_id': `f27-project-profitability-sibling:${randomUUID()}`,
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
