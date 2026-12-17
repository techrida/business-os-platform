// 0620/0621 (P7 unit F22), with src/schema/config.ts and src/schema/fx.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/fx-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fxRateCorrections, fxRevaluationLines, fxRevaluationRuns } from './schema/fx.js';
import {
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0620_fx_rate_revisions', '0621_fx_revaluation']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  fx_rate_corrections: fxRateCorrections,
  fx_revaluation_runs: fxRevaluationRuns,
  fx_revaluation_lines: fxRevaluationLines,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const match of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)(?: WHERE [^;]*)?;/g,
  )) {
    const columns = (match[3] ?? '').split(',').map((column) => column.replaceAll('"', '').trim());
    tables.get(match[2] ?? '')?.indexes.push(`${match[1] ?? ''} (${columns.join(',')})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name ?? '(unnamed)'} (${index.config.columns
          .map((column) => ('name' in column ? column.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

type Scope = TenantWithEntity;

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let rlsApp: Pool;

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:fx-schema-test'],
      ['bos.correlation_id', `fx-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function newScope(): Promise<Scope> {
  return createTenantWithEntity(app);
}

async function staffUser(scope: Scope): Promise<string> {
  const { userId } = await createStaffUser(app, scope);
  return userId;
}

async function insertRate(
  scope: Scope,
  options: {
    rateNpr?: string;
    revision?: number;
    supersededAt?: Date | null;
    rateDate?: string;
  } = {},
): Promise<string> {
  return inTx(app, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, rate_date, revision, superseded_at)
       VALUES ($1, 'USD', $2, $3, $4, $5) RETURNING id`,
      [
        scope.tenantId,
        options.rateNpr ?? '133',
        options.rateDate ?? '2026-11-20',
        options.revision ?? 1,
        options.supersededAt ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

async function insertCorrection(
  scope: Scope,
  rateId: string,
  userId: string,
  options: { newRate?: string; reason?: string; status?: string } = {},
): Promise<string> {
  return inTx(app, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.fx_rate_corrections
         (tenant_id, organization_id, fx_rate_id, new_rate_npr, reason, status, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        rateId,
        options.newRate ?? '134',
        options.reason ?? 'Correct the source rate',
        options.status ?? 'pending_approval',
        userId,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

async function insertYearAndPeriods(scope: Scope): Promise<[string, string]> {
  return inTx(app, scope, async (client) => {
    const { rows: years } = await client.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const yearId = years[0]?.id;
    if (yearId === undefined) throw new Error('fiscal year insert returned no row');
    const ids: string[] = [];
    for (const periodNo of [1, 2]) {
      const start = periodNo === 1 ? '2026-07-17' : '2026-08-17';
      const end = periodNo === 1 ? '2026-08-16' : '2026-09-16';
      const { rows: periods } = await client.query<{ id: string }>(
        `INSERT INTO app.fiscal_periods
           (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
         VALUES ($1, $2, $3, $4, 2083, $5, $6, $7, $8) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          yearId,
          periodNo,
          periodNo + 3,
          `Period ${periodNo}`,
          start,
          end,
        ],
      );
      const id = periods[0]?.id;
      if (id === undefined) throw new Error(`fiscal period ${periodNo} insert returned no row`);
      ids.push(id);
    }
    return [ids[0] ?? '', ids[1] ?? ''];
  });
}

async function insertRun(
  scope: Scope,
  periodId: string,
  userId: string,
  options: { status?: string; postedAt?: Date | null; reversedAt?: Date | null } = {},
): Promise<string> {
  return inTx(app, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.fx_revaluation_runs
         (tenant_id, organization_id, fiscal_period_id, as_of_date, rates, status, prepared_by, posted_at, reversed_at)
       VALUES ($1, $2, $3, '2026-08-16', '[]'::jsonb, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        periodId,
        options.status ?? 'draft',
        userId,
        options.postedAt ?? null,
        options.reversedAt ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

async function insertLine(
  scope: Scope,
  runId: string,
  bankAccountId: string | null,
  difference = '10.00',
): Promise<void> {
  await inTx(app, scope, async (client) => {
    await client.query(
      `INSERT INTO app.fx_revaluation_lines
         (tenant_id, organization_id, run_id, bank_account_id, currency, open_amount,
          carrying_npr, revalued_npr, difference_npr)
       VALUES ($1, $2, $3, $4, 'USD', 10.00, 1330.00, 1340.00, $5)`,
      [scope.tenantId, scope.organizationId, runId, bankAccountId, difference],
    );
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:fx-schema-test'],
    ['bos.correlation_id', 'fx-schema-test-0001'],
  ]) {
    await admin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await admin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await admin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 1 });
});

afterAll(async () => {
  await rlsApp?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0620/0621 and src/schema/fx.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('a day has one current rate and numbered revisions', async () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(getTableConfig(table).schema).toBe('app');
      expect(sorted(drizzleShape(table))).toEqual(sorted(sqlShape));
    }

    const scope = await newScope();
    await insertRate(scope);
    await expect(insertRate(scope)).rejects.toMatchObject({
      code: '23505',
      constraint: 'fx_rates_tenant_currency_date_revision_unique',
    });
    await expect(insertRate(scope, { rateNpr: '134', revision: 2 })).rejects.toMatchObject({
      code: '23505',
      constraint: 'fx_rates_tenant_currency_date_current_unique',
    });
    await inTx(app, scope, async (client) => {
      await client.query(
        `UPDATE app.fx_rates SET superseded_at = now()
         WHERE tenant_id = $1 AND currency = 'USD' AND rate_date = '2026-11-20' AND revision = 1`,
        [scope.tenantId],
      );
    });
    await expect(insertRate(scope, { rateNpr: '134', revision: 2 })).resolves.toEqual(
      expect.any(String),
    );
    await expect(
      insertRate(scope, { rateNpr: '135', revision: 0, rateDate: '2026-11-21' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_rates_revision_check',
    });
  });

  it('one waiting correction per rate, with a reason and a positive rate', async () => {
    const scope = await newScope();
    const userId = await staffUser(scope);
    const rateId = await insertRate(scope, { rateDate: '2026-11-20' });
    await insertCorrection(scope, rateId, userId);
    await expect(insertCorrection(scope, rateId, userId)).rejects.toMatchObject({
      code: '23505',
      constraint: 'fx_rate_corrections_tenant_rate_pending_unique',
    });
    const appliedRateId = await insertRate(scope, { rateDate: '2026-11-21' });
    await expect(
      insertCorrection(scope, appliedRateId, userId, { status: 'applied' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_rate_corrections_applied_check',
    });
    await expect(
      insertCorrection(scope, await insertRate(scope, { rateDate: '2026-11-22' }), userId, {
        reason: '  ',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_rate_corrections_reason_check',
    });
    await expect(
      insertCorrection(scope, await insertRate(scope, { rateDate: '2026-11-23' }), userId, {
        newRate: '0',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_rate_corrections_new_rate_check',
    });
  });

  it('revaluation lines name one subject and keep the difference exact', async () => {
    const scope = await newScope();
    const userId = await staffUser(scope);
    const [periodId, nextPeriodId] = await insertYearAndPeriods(scope);
    const runId = await insertRun(scope, periodId, userId);
    const bank = await createCompanyBankAccount(app, scope);

    await expect(insertLine(scope, runId, null)).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_revaluation_lines_subject_check',
    });
    await expect(insertLine(scope, runId, bank.id, '9.00')).rejects.toMatchObject({
      code: '23514',
      constraint: 'fx_revaluation_lines_difference_check',
    });
    await expect(
      insertRun(scope, nextPeriodId, userId, { status: 'reversed', postedAt: new Date() }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'fx_revaluation_runs_reversed_check' });
    await expect(insertRun(scope, periodId, userId)).rejects.toMatchObject({
      code: '23505',
      constraint: 'fx_revaluation_runs_tenant_org_period_draft_unique',
    });
  });

  it('tenant B sees no correction, run or line of tenant A', async () => {
    const a = await newScope();
    const b = await newScope();
    const userId = await staffUser(a);
    const rateId = await insertRate(a);
    const [periodId] = await insertYearAndPeriods(a);
    const runId = await insertRun(a, periodId, userId);
    const bank = await createCompanyBankAccount(app, a);
    await insertCorrection(a, rateId, userId);
    await insertLine(a, runId, bank.id);

    const counts = (scope: Scope) =>
      inTx(rlsApp, scope, async (client) => {
        const corrections = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM app.fx_rate_corrections',
        );
        const runs = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM app.fx_revaluation_runs',
        );
        const lines = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM app.fx_revaluation_lines',
        );
        return [corrections.rows[0]?.count, runs.rows[0]?.count, lines.rows[0]?.count];
      });

    await expect(counts(a)).resolves.toEqual([1, 1, 1]);
    await expect(counts(b)).resolves.toEqual([0, 0, 0]);
  });
});
