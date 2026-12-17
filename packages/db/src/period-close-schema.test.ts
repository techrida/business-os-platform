// 0645_period_close (P7 unit F25), with src/schema/gl-close.ts and gl-periods.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/period-close-schema.test.ts
// The Drizzle tables describe the SQL; the database refuses bad close rows and period_balances is append-only.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Use the package-root source entry because @bos/db has no runtime dependency on @bos/contracts.
import { PERIOD_CLOSE_ITEM_KEYS as CONTRACT_PERIOD_CLOSE_ITEM_KEYS } from '../../contracts/src/index.js';
import {
  PERIOD_CLOSE_ITEM_KEY_VALUES,
  periodBalances,
  periodCloseChecklists,
  periodCloseItems,
} from './schema/gl-close.js';
import { fiscalYearCloses, fiscalYears } from './schema/gl-periods.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SQL_TEXT = readFileSync(
  new URL('../migrations/0645_period_close.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  period_close_checklists: periodCloseChecklists,
  period_close_items: periodCloseItems,
  period_balances: periodBalances,
  fiscal_year_closes: fiscalYearCloses,
};

interface Shape {
  columns: string[];
  constraints: string[];
}

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [] };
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
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.primaryKeys.map((p) => p.getName()),
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
});

describe('0645_period_close and src/schema/gl-close.ts, gl-periods.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('drizzle tables match 0645 and the key list matches the contract', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const name of Object.keys(DRIZZLE)) {
      const table = DRIZZLE[name];
      if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
      expect(getTableConfig(table).schema).toBe('app');
      expect(sorted(drizzleShape(table))).toEqual(
        sorted(parsed.get(name) ?? { columns: [], constraints: [] }),
      );
    }

    // fiscal_years.closing_journal_id and its FK exist in both.
    const yearConfig = getTableConfig(fiscalYears);
    expect(yearConfig.columns.some((c) => c.name === 'closing_journal_id')).toBe(true);
    expect(yearConfig.foreignKeys.map((fk) => fk.getName())).toContain(
      'fiscal_years_closing_journal_fk',
    );
    expect(SQL_TEXT).toContain(
      'ALTER TABLE "app"."fiscal_years" ADD COLUMN "closing_journal_id" uuid;',
    );
    expect(SQL_TEXT).toContain(
      'ALTER TABLE "app"."fiscal_years" ADD CONSTRAINT "fiscal_years_closing_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "closing_journal_id") REFERENCES "app"."journals"("tenant_id", "organization_id", "id")',
    );

    // Every new table is audited and has the tenant rule.
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\)/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
    const ruled = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(ruled.sort()).toEqual(Object.keys(DRIZZLE).sort());

    // period_balances is append-only.
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "period_balances_append_only" BEFORE UPDATE OR DELETE ON "app"."period_balances"',
    );
    expect(SQL_TEXT).toContain('REVOKE UPDATE, DELETE ON "app"."period_balances" FROM "bos_app";');

    expect([...PERIOD_CLOSE_ITEM_KEY_VALUES]).toEqual([...CONTRACT_PERIOD_CLOSE_ITEM_KEYS]);
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:period-close-schema-test'],
      ['bos.correlation_id', `period-close-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

interface World {
  scope: Scope;
  userId: string;
  yearId: string;
  periodId: string;
  accountId: string;
  checklistId: string;
}

async function world(): Promise<World> {
  const scope = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, scope);
  return inTx(owner, scope, async (c) => {
    const year = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date, created_by)
       VALUES ($1, $2, '2082/83', '2025-07-17', '2026-07-16', $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, userId],
    );
    const period = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2082, 4, 'Shrawan', '2025-07-17', '2025-08-16') RETURNING id`,
      [scope.tenantId, scope.organizationId, year.rows[0]!.id],
    );
    const account = await c.query<{ id: string }>(
      `INSERT INTO app.gl_accounts
         (tenant_id, organization_id, code, name, type, normal_side, effective_from)
       VALUES ($1, $2, '1000', 'Cash', 'asset', 'debit', '2025-07-17') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const checklist = await c.query<{ id: string }>(
      `INSERT INTO app.period_close_checklists (tenant_id, organization_id, fiscal_period_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, period.rows[0]!.id],
    );
    return {
      scope,
      userId,
      yearId: year.rows[0]!.id,
      periodId: period.rows[0]!.id,
      accountId: account.rows[0]!.id,
      checklistId: checklist.rows[0]!.id,
    };
  });
}

async function insertItem(
  w: World,
  input: {
    key?: string;
    state?: 'open' | 'done' | 'waived';
    signedBy?: string | null;
    signedAt?: string | null;
    note?: string | null;
  } = {},
): Promise<void> {
  await inTx(owner, w.scope, (c) =>
    c.query(
      `INSERT INTO app.period_close_items
         (tenant_id, organization_id, checklist_id, key, state, signed_by, signed_at, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        w.checklistId,
        input.key ?? 'inventory',
        input.state ?? 'open',
        input.signedBy ?? null,
        input.signedAt ?? null,
        input.note ?? null,
      ],
    ),
  );
}

async function pgError(
  promise: Promise<unknown>,
): Promise<{ code: string | undefined; constraint: string | undefined; message: string }> {
  try {
    await promise;
  } catch (error) {
    const pg = error as { code?: string; constraint?: string; message?: string };
    return { code: pg.code, constraint: pg.constraint, message: pg.message ?? String(error) };
  }
  throw new Error('expected the database call to fail');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:period-close-schema-test'],
    ['bos.correlation_id', 'period-close-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the database refuses bad close rows', () => {
  it('rejects a waived item without a note', async () => {
    const w = await world();
    const error = await pgError(
      insertItem(w, {
        state: 'waived',
        signedBy: w.userId,
        signedAt: new Date().toISOString(),
        note: null,
      }),
    );
    expect(error.code).toBe('23514');
    expect(error.constraint).toBe('period_close_items_waived_check');
  });

  it('rejects a done item with no signer', async () => {
    const w = await world();
    const error = await pgError(insertItem(w, { state: 'done' }));
    expect(error.code).toBe('23514');
    expect(error.constraint).toBe('period_close_items_signed_check');
  });

  it('rejects a second item of the same key', async () => {
    const w = await world();
    await insertItem(w, { key: 'inventory' });
    const error = await pgError(insertItem(w, { key: 'inventory' }));
    expect(error.code).toBe('23505');
    expect(error.constraint).toBe('period_close_items_tenant_org_checklist_key_unique');
  });

  it('rejects a period balance whose closing does not equal opening + debit - credit', async () => {
    const w = await world();
    const error = await pgError(
      inTx(owner, w.scope, (c) =>
        c.query(
          `INSERT INTO app.period_balances
             (tenant_id, organization_id, fiscal_period_id, gl_account_id, opening_npr, debit_npr, credit_npr, closing_npr)
           VALUES ($1, $2, $3, $4, 100, 50, 20, 100)`,
          [w.scope.tenantId, w.scope.organizationId, w.periodId, w.accountId],
        ),
      ),
    );
    expect(error.code).toBe('23514');
    expect(error.constraint).toBe('period_balances_sum_check');
  });

  it('refuses an UPDATE of period_balances as bos_app', async () => {
    const w = await world();
    await inTx(owner, w.scope, (c) =>
      c.query(
        `INSERT INTO app.period_balances
           (tenant_id, organization_id, fiscal_period_id, gl_account_id, opening_npr, debit_npr, credit_npr, closing_npr)
         VALUES ($1, $2, $3, $4, 100, 50, 20, 130)`,
        [w.scope.tenantId, w.scope.organizationId, w.periodId, w.accountId],
      ),
    );
    const error = await pgError(
      inTx(app, w.scope, (c) =>
        c.query(
          'UPDATE app.period_balances SET closing_npr = closing_npr WHERE fiscal_period_id = $1',
          [w.periodId],
        ),
      ),
    );
    expect(error.code).toBe('42501');
  });
});
