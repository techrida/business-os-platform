// Integration tests of payroll configuration (P7 F28; tests I1 to I16) on a real Postgres: the controller, services,
// formula checks, audit rows, example sources and locked-run registry. Real: migrations, bos_app queries, the
// controller and services through a Nest testing module. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/config/payroll-config.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type {
  CreatePayrollComponentBody,
  PayrollComponentCalc,
  PayrollComponentDto,
  PayrollComponentKind,
  PayrollTableBand,
  PayrollTableDto,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { PayrollHarness, type World } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: PayrollHarness;
let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;

const TAX_ROWS: PayrollTableBand[] = [
  { from: '0.00', to: '500000.00', rate: '1', fixed: '0.00' },
  { from: '500000.00', to: '700000.00', rate: '10', fixed: '5000.00' },
  { from: '700000.00', to: null, rate: '20', fixed: '25000.00' },
];

interface ErrorBody {
  code?: string;
  message?: string;
  reason?: string;
  details?: Record<string, string>;
}

async function fail(run: () => Promise<unknown>): Promise<{ status: number; body: ErrorBody }> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    return { status: error.getStatus(), body: error.getResponse() as ErrorBody };
  }
  throw new Error('Expected the request to be refused');
}

function componentBody(
  code: string,
  calc: PayrollComponentCalc,
  options: {
    name?: string;
    kind?: PayrollComponentKind;
    sort?: number;
    formula?: string;
    params?: Record<string, string>;
    effectiveFrom?: string;
  } = {},
): CreatePayrollComponentBody {
  return {
    code,
    name: options.name ?? code,
    kind: options.kind ?? 'earning',
    calc,
    tags: [],
    sort: options.sort ?? 0,
    version: {
      effectiveFrom: options.effectiveFrom ?? '2026-01-01',
      ...(options.formula !== undefined ? { formula: options.formula } : {}),
      params: options.params ?? {},
    },
  };
}

async function createComponent(
  world: World,
  body: CreatePayrollComponentBody,
): Promise<PayrollComponentDto> {
  h.act(world);
  return h.controller.createComponent(randomUUID(), body);
}

async function saveTable(
  world: World,
  body: {
    key: string;
    effectiveFrom: string;
    dimension: Record<string, string>;
    rows: PayrollTableBand[];
  },
): Promise<PayrollTableDto> {
  h.act(world);
  return h.controller.saveTable(randomUUID(), body);
}

async function auditEvents(scope: TxScope): Promise<number> {
  const { rows } = await ownerPool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM audit.audit_events
     WHERE tenant_id = $1 AND organization_id = $2`,
    [scope.tenantId, scope.organizationId],
  );
  return rows[0]?.count ?? 0;
}

async function workedExample(world: World): Promise<{
  basic: PayrollComponentDto;
  hra: PayrollComponentDto;
  lunch: PayrollComponentDto;
  ssfEe: PayrollComponentDto;
  ssfEr: PayrollComponentDto;
  tax: PayrollComponentDto;
}> {
  await saveTable(world, {
    key: 'income_tax',
    effectiveFrom: '2026-01-01',
    dimension: {},
    rows: TAX_ROWS,
  });
  const basic = await createComponent(
    world,
    componentBody('BASIC', 'fixed', { name: 'Basic salary', sort: 10 }),
  );
  const hra = await createComponent(
    world,
    componentBody('HRA', 'formula', {
      name: 'House rent allowance',
      sort: 20,
      formula: 'round(BASIC * pct / 100, 2)',
      params: { pct: '40' },
    }),
  );
  const lunch = await createComponent(
    world,
    componentBody('LUNCH', 'formula', {
      name: 'Lunch allowance',
      sort: 30,
      formula: 'prorate(3000, present_days, period_days)',
    }),
  );
  const ssfEe = await createComponent(
    world,
    componentBody('SSF_EE', 'formula', {
      name: 'Social security, employee',
      kind: 'deduction',
      sort: 40,
      formula: 'BASIC * 11 / 100',
    }),
  );
  const ssfEr = await createComponent(
    world,
    componentBody('SSF_ER', 'formula', {
      name: 'Social security, employer',
      kind: 'employer_contribution',
      sort: 50,
      formula: 'BASIC * 20 / 100',
    }),
  );
  const tax = await createComponent(
    world,
    componentBody('TAX', 'table', {
      name: 'Income tax',
      kind: 'deduction',
      sort: 60,
      formula: 'round(band(income_tax, (BASIC + HRA) * 12) / 12, 2)',
    }),
  );
  return { basic, hra, lunch, ssfEe, ssfEr, tax };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  h = await PayrollHarness.create({ appPool, db });
}, 180_000);

afterAll(async () => {
  await h?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('payroll configuration routes (F28)', () => {
  it('I1 lists components with versions and links to a reader', async () => {
    const world = await h.newWorld();
    const otherScope = await h.newEntity(world);
    const basic = await createComponent(
      world,
      componentBody('BASIC', 'fixed', { name: 'Basic salary', sort: 10 }),
    );
    const hra = await createComponent(
      world,
      componentBody('HRA', 'formula', {
        name: 'House rent allowance',
        sort: 20,
        formula: 'round(BASIC * pct / 100, 2)',
        params: { pct: '40' },
      }),
    );
    await createComponent(
      { ...world, scope: otherScope },
      componentBody('OTHER', 'fixed', { name: 'Other entity' }),
    );

    h.act(world, ['payroll.run.read']);
    const before = await h.controller.listComponents();
    expect(before.map((row) => row.code)).toEqual(['BASIC', 'HRA']);
    expect(before.find((row) => row.code === 'BASIC')?.linked).toBe(false);
    expect(before.find((row) => row.code === 'HRA')?.versions[0]?.formula).toBe(
      'round(BASIC * pct / 100, 2)',
    );

    await withTx(h.db, world.scope, systemActor('payroll-test'), async (tx) => {
      const account = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
        VALUES (${world.scope.tenantId}, ${world.scope.organizationId}, 'PAY-EXP', 'Payroll expense',
                'expense', 'debit', '2026-01-01') RETURNING id`);
      const accountId = account.rows[0]?.id;
      if (accountId === undefined) throw new Error('no gl account row');
      await tx.execute(sql`
        INSERT INTO app.gl_account_links
          (tenant_id, organization_id, owner_type, owner_id, purpose, gl_account_id)
        VALUES (${world.scope.tenantId}, ${world.scope.organizationId}, 'payroll_component',
                ${basic.id}, 'expense', ${accountId})`);
    });

    h.act(world, ['payroll.run.read']);
    const after = await h.controller.listComponents();
    expect(after.find((row) => row.code === 'BASIC')?.linked).toBe(true);
    expect(after.find((row) => row.code === 'HRA')?.linked).toBe(false);
    expect(after.find((row) => row.code === 'HRA')?.id).toBe(hra.id);
  });

  it('I2 refuses callers without a payroll key', async () => {
    const world = await h.newWorld();
    for (const grants of [[], ['payroll.salary.read']] as const) {
      h.act(world, grants);
      const list = await fail(() => h.controller.listComponents());
      expect(list.status).toBe(403);
      expect(list.body.code).toBe('forbidden');
    }
    h.act(world, ['payroll.run.read']);
    const post = await fail(() =>
      h.controller.createComponent(randomUUID(), componentBody('BASIC', 'fixed')),
    );
    expect(post.status).toBe(403);
    expect(post.body.code).toBe('forbidden');
  });

  it('I3 creates a component with its first version and audits it', async () => {
    const world = await h.newWorld();
    const dto = await createComponent(
      world,
      componentBody('HRA', 'formula', {
        name: 'House rent allowance',
        formula: 'round(10 * pct / 100, 2)',
        params: { pct: '40' },
      }),
    );
    expect(dto).toMatchObject({
      code: 'HRA',
      name: 'House rent allowance',
      kind: 'earning',
      calc: 'formula',
      status: 'active',
      version: 1,
    });
    expect(dto.versions).toHaveLength(1);
    expect(dto.versions[0]).toMatchObject({
      componentId: dto.id,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      isExample: true,
      createdBy: world.userId,
    });

    const { rows } = await ownerPool.query<{
      action: string;
      entity_type: string;
      entity_id: string;
    }>(
      `SELECT action, entity_type, entity_id FROM audit.audit_events
       WHERE tenant_id = $1 AND organization_id = $2 ORDER BY id`,
      [world.scope.tenantId, world.scope.organizationId],
    );
    const service = rows.filter((row) => row.action === 'payroll.component.created');
    expect(service).toHaveLength(1);
    expect(service[0]?.entity_type).toBe('payroll_components');
    expect(service[0]?.entity_id).toBe(dto.id);
    const triggers = rows
      .filter(
        (row) =>
          row.action === 'payroll_components.insert' ||
          row.action === 'payroll_component_versions.insert',
      )
      .map((row) => row.action)
      .sort();
    expect(triggers).toEqual(['payroll_component_versions.insert', 'payroll_components.insert']);
  });

  it('I4 refuses a code taken in another case, allows it in another entity', async () => {
    const world = await h.newWorld();
    await withTx(h.db, world.scope, systemActor('payroll-test'), (tx) =>
      tx.execute(sql`
        INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc)
        VALUES (${world.scope.tenantId}, ${world.scope.organizationId}, 'Basic', 'Basic', 'earning', 'fixed')`),
    );
    h.act(world);
    const refused = await fail(() =>
      h.controller.createComponent(randomUUID(), componentBody('BASIC', 'fixed')),
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'payroll_component_code_taken',
      message: 'Another payroll component already uses the code BASIC',
      details: { code: 'BASIC' },
    });

    const entityB = await h.newEntity(world);
    const created = await createComponent(
      { ...world, scope: entityB },
      componentBody('BASIC', 'fixed'),
    );
    expect(created.code).toBe('BASIC');
  });

  it('I5 refuses a formula with an unknown name and stores nothing', async () => {
    const world = await h.newWorld();
    await createComponent(world, componentBody('BASIC', 'fixed', { name: 'Basic salary' }));
    h.act(world);
    const refused = await fail(() =>
      h.controller.createComponent(
        randomUUID(),
        componentBody('HRA', 'formula', { formula: 'BASIC * pct / 100', params: {} }),
      ),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'payroll_formula_invalid',
      message: 'Unknown name pct. Add it as a parameter or use a payroll input',
      details: {
        position: '8',
        message: 'Unknown name pct. Add it as a parameter or use a payroll input',
      },
    });
    expect(await h.count('payroll_components', world.scope)).toBe(1);
    expect(await h.count('payroll_component_versions', world.scope)).toBe(1);
  });

  it('I6 adds a version and closes the open one', async () => {
    const world = await h.newWorld();
    const hra = await createComponent(world, componentBody('HRA', 'formula', { formula: '10' }));
    h.act(world);
    const updated = await h.controller.addVersion(hra.id, randomUUID(), {
      effectiveFrom: '2026-07-01',
      formula: '20',
      params: {},
    });
    expect(updated.version).toBe(2);
    expect(
      updated.versions.map((version) => ({
        effectiveFrom: version.effectiveFrom,
        effectiveTo: version.effectiveTo,
        formula: version.formula,
      })),
    ).toEqual([
      { effectiveFrom: '2026-07-01', effectiveTo: null, formula: '20' },
      { effectiveFrom: '2026-01-01', effectiveTo: '2026-07-01', formula: '10' },
    ]);
    const { rows } = await ownerPool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit.audit_events
       WHERE tenant_id = $1 AND organization_id = $2 AND action = 'payroll.component_version.created'`,
      [world.scope.tenantId, world.scope.organizationId],
    );
    expect(rows[0]?.count).toBe(1);

    const refused = await fail(() =>
      h.controller.addVersion(hra.id, randomUUID(), {
        effectiveFrom: '2026-07-01',
        formula: '30',
        params: {},
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'unprocessable',
      message: 'A new version must start after 2026-07-01',
    });
  });

  it('I7 refuses a version that makes a cycle', async () => {
    const world = await h.newWorld();
    const b = await createComponent(world, componentBody('B1', 'formula', { formula: '1' }));
    await createComponent(world, componentBody('A1', 'formula', { formula: 'B1 + 1' }));
    h.act(world);
    const refused = await fail(() =>
      h.controller.addVersion(b.id, randomUUID(), {
        effectiveFrom: '2026-07-01',
        formula: 'A1 + 1',
        params: {},
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'payroll_formula_invalid',
      message: 'Formula cycle: B1 -> A1 -> B1',
      details: { position: '0', message: 'Formula cycle: B1 -> A1 -> B1' },
    });
    h.act(world, ['payroll.run.read']);
    const rows = await h.controller.listComponents();
    expect(rows.find((row) => row.code === 'B1')?.versions).toHaveLength(1);
  });

  it('I8 updates with expectedVersion and refuses retiring a used component', async () => {
    const world = await h.newWorld();
    const basic = await createComponent(
      world,
      componentBody('BASIC', 'fixed', { name: 'Basic salary' }),
    );
    const hra = await createComponent(
      world,
      componentBody('HRA', 'formula', {
        name: 'House rent allowance',
        formula: 'round(BASIC * pct / 100, 2)',
        params: { pct: '40' },
      }),
    );
    h.act(world);
    const renamed = await h.controller.updateComponent(hra.id, randomUUID(), {
      expectedVersion: 1,
      component: { name: 'House rent allowance updated' },
    });
    expect(renamed.name).toBe('House rent allowance updated');
    expect(renamed.version).toBe(2);

    const stale = await fail(() =>
      h.controller.updateComponent(hra.id, randomUUID(), {
        expectedVersion: 1,
        component: { name: 'Again' },
      }),
    );
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      code: 'conflict',
      message: 'This component changed since you opened it',
    });

    const used = await fail(() =>
      h.controller.updateComponent(basic.id, randomUUID(), {
        expectedVersion: 1,
        component: { status: 'retired' },
      }),
    );
    expect(used.status).toBe(422);
    expect(used.body).toMatchObject({
      code: 'unprocessable',
      message: 'HRA uses this component in its formula',
    });

    const retired = await h.controller.updateComponent(hra.id, randomUUID(), {
      expectedVersion: 2,
      component: { status: 'retired' },
    });
    expect(retired.status).toBe('retired');
    expect(retired.retiredAt).not.toBeNull();

    const version = await fail(() =>
      h.controller.addVersion(hra.id, randomUUID(), {
        effectiveFrom: '2026-07-01',
        formula: '10',
        params: {},
      }),
    );
    expect(version.status).toBe(422);
    expect(version.body).toMatchObject({
      code: 'unprocessable',
      message: 'A retired component gets no new version',
    });
  });

  it('I9 answers 409 when a locked run covers the date', async () => {
    const world = await h.newWorld();
    const basic = await createComponent(world, componentBody('LOCKED', 'fixed'));
    let locked = true;
    h.locked.register((_tx, _scope, fromDate) =>
      Promise.resolve(locked && fromDate <= '2026-06-30'),
    );
    h.act(world);
    const version = await fail(() =>
      h.controller.addVersion(basic.id, randomUUID(), {
        effectiveFrom: '2026-06-01',
        params: {},
      }),
    );
    expect(version.status).toBe(409);
    expect(version.body).toMatchObject({
      code: 'payroll_version_overlaps_locked_run',
      message: 'A locked payroll run already covers 2026-06-01 or a later day',
      details: { effectiveFrom: '2026-06-01' },
    });
    const table = await fail(() =>
      h.controller.saveTable(randomUUID(), {
        key: 'locked_tax',
        effectiveFrom: '2026-06-01',
        dimension: {},
        rows: TAX_ROWS,
      }),
    );
    expect(table.status).toBe(409);
    expect(table.body).toMatchObject({
      code: 'payroll_version_overlaps_locked_run',
      message: 'A locked payroll run already covers 2026-06-01 or a later day',
      details: { effectiveFrom: '2026-06-01' },
    });
    expect(await h.count('payroll_component_versions', world.scope)).toBe(1);
    expect(await h.count('payroll_tables', world.scope)).toBe(0);

    locked = false;
    const created = await h.controller.addVersion(basic.id, randomUUID(), {
      effectiveFrom: '2026-06-01',
      params: {},
    });
    expect(created.versions).toHaveLength(2);
  });

  it('I10 saves a band table as a new dated row and closes the previous one', async () => {
    const world = await h.newWorld();
    const first = await saveTable(world, {
      key: 'income_tax',
      effectiveFrom: '2026-01-01',
      dimension: {},
      rows: TAX_ROWS,
    });
    const second = await saveTable(world, {
      key: 'income_tax',
      effectiveFrom: '2026-07-16',
      dimension: {},
      rows: TAX_ROWS,
    });
    const married = await saveTable(world, {
      key: 'income_tax',
      effectiveFrom: '2026-01-01',
      dimension: { marital: 'married' },
      rows: TAX_ROWS,
    });
    h.act(world, ['payroll.run.read']);
    const rows = await h.controller.listTables({ key: 'income_tax' });
    expect(rows).toHaveLength(3);
    expect(rows[0]?.id).toBe(second.id);
    const firstNow = rows.find((row) => row.id === first.id);
    expect(firstNow).toMatchObject({ effectiveTo: '2026-07-16', version: 2 });
    expect(rows.find((row) => row.id === second.id)).toMatchObject({
      effectiveTo: null,
      version: 1,
    });
    expect(rows.find((row) => row.id === married.id)).toMatchObject({
      dimension: { marital: 'married' },
      effectiveTo: null,
    });
    const { rows: auditRows } = await ownerPool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit.audit_events
       WHERE tenant_id = $1 AND organization_id = $2
         AND entity_type = 'payroll_tables' AND action = 'payroll.table.saved'`,
      [world.scope.tenantId, world.scope.organizationId],
    );
    expect(auditRows[0]?.count).toBe(3);

    h.act(world);
    const refused = await fail(() =>
      h.controller.saveTable(randomUUID(), {
        key: 'income_tax',
        effectiveFrom: '2026-07-16',
        dimension: {},
        rows: TAX_ROWS,
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'payroll_table_invalid',
      message: 'A table for this key and dimension already starts on 2026-07-16',
      details: { effectiveFrom: '2026-07-16' },
    });
  });

  it('I11 refuses broken bands and stores nothing', async () => {
    const world = await h.newWorld();
    h.act(world);
    const refused = await fail(() =>
      h.controller.saveTable(randomUUID(), {
        key: 'income_tax',
        effectiveFrom: '2026-01-01',
        dimension: {},
        rows: [
          { from: '0.00', to: '500000.00', rate: '1', fixed: '0.00' },
          { from: '600000.00', to: null, rate: '20', fixed: '25000.00' },
        ],
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'payroll_table_invalid',
      message: 'Band 2: it must start where band 1 ends (500000.00)',
      details: { band: '2' },
    });
    expect(await h.count('payroll_tables', world.scope)).toBe(0);
  });

  it("I12 the test calculation gives each component's figure", async () => {
    const world = await h.newWorld();
    const example = await workedExample(world);
    const auditBefore = await auditEvents(world.scope);
    const countsBefore = [
      await h.count('payroll_components', world.scope),
      await h.count('payroll_component_versions', world.scope),
      await h.count('payroll_tables', world.scope),
    ];
    h.act(world);
    const result = await h.controller.testCalculation({
      asOf: '2026-08-01',
      amounts: [{ componentId: example.basic.id, amount: '50000.00' }],
      inputs: { present_days: '20', period_days: '30' },
    });
    expect(result).toEqual({
      lines: [
        {
          componentId: example.basic.id,
          code: 'BASIC',
          kind: 'earning',
          amount: '50000.00',
          inputs: {},
        },
        {
          componentId: example.hra.id,
          code: 'HRA',
          kind: 'earning',
          amount: '20000.00',
          inputs: { pct: '40' },
        },
        {
          componentId: example.lunch.id,
          code: 'LUNCH',
          kind: 'earning',
          amount: '2000.00',
          inputs: { present_days: '20', period_days: '30' },
        },
        {
          componentId: example.ssfEe.id,
          code: 'SSF_EE',
          kind: 'deduction',
          amount: '5500.00',
          inputs: {},
        },
        {
          componentId: example.ssfEr.id,
          code: 'SSF_ER',
          kind: 'employer_contribution',
          amount: '10000.00',
          inputs: {},
        },
        {
          componentId: example.tax.id,
          code: 'TAX',
          kind: 'deduction',
          amount: '4416.67',
          inputs: {},
        },
      ],
      gross: '72000.00',
      deductions: '9916.67',
      net: '62083.33',
      usesExample: true,
    });
    expect(await auditEvents(world.scope)).toBe(auditBefore);
    expect([
      await h.count('payroll_components', world.scope),
      await h.count('payroll_component_versions', world.scope),
      await h.count('payroll_tables', world.scope),
    ]).toEqual(countsBefore);
  });

  it('I13 uses a draft formula and reports a formula error with its component', async () => {
    const world = await h.newWorld();
    const example = await workedExample(world);
    h.act(world);
    const result = await h.controller.testCalculation({
      asOf: '2026-08-01',
      amounts: [{ componentId: example.basic.id, amount: '50000.00' }],
      inputs: { present_days: '20', period_days: '30' },
      draftFormula: { componentId: example.hra.id, formula: 'BASIC * 0.3' },
    });
    expect(result).toEqual({
      lines: [
        {
          componentId: example.basic.id,
          code: 'BASIC',
          kind: 'earning',
          amount: '50000.00',
          inputs: {},
        },
        {
          componentId: example.hra.id,
          code: 'HRA',
          kind: 'earning',
          amount: '15000.00',
          inputs: {},
        },
        {
          componentId: example.lunch.id,
          code: 'LUNCH',
          kind: 'earning',
          amount: '2000.00',
          inputs: { present_days: '20', period_days: '30' },
        },
        {
          componentId: example.ssfEe.id,
          code: 'SSF_EE',
          kind: 'deduction',
          amount: '5500.00',
          inputs: {},
        },
        {
          componentId: example.ssfEr.id,
          code: 'SSF_ER',
          kind: 'employer_contribution',
          amount: '10000.00',
          inputs: {},
        },
        {
          componentId: example.tax.id,
          code: 'TAX',
          kind: 'deduction',
          amount: '3416.67',
          inputs: {},
        },
      ],
      gross: '67000.00',
      deductions: '8916.67',
      net: '58083.33',
      usesExample: true,
    });

    const refused = await fail(() =>
      h.controller.testCalculation({
        asOf: '2026-08-01',
        amounts: [{ componentId: example.basic.id, amount: '50000.00' }],
        inputs: { present_days: '20', period_days: '30' },
        draftFormula: { componentId: example.hra.id, formula: 'BASIC * foo' },
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'payroll_formula_invalid',
      message: 'Unknown name foo. Add it as a parameter or use a payroll input',
      details: {
        position: '8',
        message: 'Unknown name foo. Add it as a parameter or use a payroll input',
        code: 'HRA',
      },
    });
  });

  it('I14 leaves out components with no version on the day and refuses readers', async () => {
    const world = await h.newWorld();
    await createComponent(world, componentBody('BASIC', 'fixed', { effectiveFrom: '2026-01-01' }));
    h.act(world);
    const result = await h.controller.testCalculation({
      asOf: '2025-12-31',
      amounts: [],
      inputs: {},
    });
    expect(result).toEqual({
      lines: [],
      gross: '0.00',
      deductions: '0.00',
      net: '0.00',
      usesExample: false,
    });
    h.act(world, ['payroll.run.read']);
    const refused = await fail(() =>
      h.controller.testCalculation({ asOf: '2025-12-31', amounts: [], inputs: {} }),
    );
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('forbidden');
  });

  it('I15 registers the link owner and the example sources', async () => {
    const world = await h.newWorld();
    const basic = await createComponent(
      world,
      componentBody('BASIC', 'fixed', { name: 'Basic salary' }),
    );
    h.initModule();
    const owner = h.linkOwners.sources().find((source) => source.ownerType === 'payroll_component');
    expect(owner).toBeDefined();
    if (owner === undefined) throw new Error('no payroll link owner');
    const rows = await withTx(
      h.db,
      world.scope,
      systemActor('payroll-test'),
      (tx) => owner.listRows(tx, world.scope),
      READ_ONLY,
    );
    expect(rows).toEqual([{ ownerId: basic.id, label: 'BASIC Basic salary', active: true }]);
    const sources = h.examples.sources();
    for (const table of ['payroll_component_versions', 'payroll_tables']) {
      expect(sources.find((source) => source.table === table)?.area).toBe('payroll');
    }
  });

  it('I16 sign-off clears the example flag', async () => {
    const world = await h.newWorld();
    const basic = await createComponent(world, componentBody('BASIC', 'fixed'));
    const versionId = basic.versions[0]?.id;
    if (versionId === undefined) throw new Error('no version row');
    const table = await saveTable(world, {
      key: 'income_tax',
      effectiveFrom: '2026-01-01',
      dimension: {},
      rows: TAX_ROWS,
    });
    const signoffId = await withTx(h.db, world.scope, systemActor('payroll-test'), async (tx) => {
      const documentId = randomUUID();
      await tx.execute(sql`
        INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
        VALUES (${documentId}, ${world.scope.tenantId}, ${world.scope.organizationId},
                'adviser_signoff', ${world.scope.organizationId}, ${world.userId})`);
      const signoff = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.adviser_signoffs
          (tenant_id, organization_id, area, adviser_name, signed_on, document_id, recorded_by)
        VALUES (${world.scope.tenantId}, ${world.scope.organizationId}, 'payroll',
                'Asha Accountant', '2026-12-01', ${documentId}, ${world.userId}) RETURNING id`);
      const id = signoff.rows[0]?.id;
      if (id === undefined) throw new Error('no signoff row');
      return id;
    });

    h.initModule();
    const sources = h.examples.sources();
    const versionSource = sources.find((source) => source.table === 'payroll_component_versions');
    const tableSource = sources.find((source) => source.table === 'payroll_tables');
    if (versionSource === undefined || tableSource === undefined) {
      throw new Error('missing example sources');
    }
    await withTx(h.db, world.scope, systemActor('payroll-test'), async (tx) => {
      expect(await versionSource.countExample(tx, world.scope)).toBe(1);
      expect(await tableSource.countExample(tx, world.scope)).toBe(1);
      expect(await versionSource.markReviewed(tx, world.scope, [], signoffId)).toBe(0);
      expect(await tableSource.markReviewed(tx, world.scope, [], signoffId)).toBe(0);
      expect(await versionSource.markReviewed(tx, world.scope, [versionId], signoffId)).toBe(1);
      expect(await tableSource.markReviewed(tx, world.scope, [table.id], signoffId)).toBe(1);
      expect(await versionSource.countExample(tx, world.scope)).toBe(0);
      expect(await tableSource.countExample(tx, world.scope)).toBe(0);
    });

    const versionRows = await ownerPool.query<{ is_example: boolean; signoff_id: string | null }>(
      'SELECT is_example, signoff_id FROM app.payroll_component_versions WHERE id = $1',
      [versionId],
    );
    expect(versionRows.rows[0]).toEqual({ is_example: false, signoff_id: signoffId });
    const tableRows = await ownerPool.query<{
      is_example: boolean;
      signoff_id: string | null;
      version: number;
    }>('SELECT is_example, signoff_id, version FROM app.payroll_tables WHERE id = $1', [table.id]);
    expect(tableRows.rows[0]).toEqual({ is_example: false, signoff_id: signoffId, version: 2 });
  });
});
