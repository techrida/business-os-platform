// 0350_posting_contract (P7 unit F01), with src/schema/gl-periods.ts and gl-books.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/posting-contract-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints, indexes by name); every new table is audited and
//     has the tenant rule, and posting_events gets no tenant rule here (0314 adds it);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * years and periods of one entity never overlap, and their close timestamps follow the status;
//   * gl_books only moves forward and is never deleted; adviser_signoffs is append-only;
//   * posting_events accepts v2 rows with a date and one reversal per event.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the entity set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import * as api from './index.js';
import * as glBooksModule from './schema/gl-books.js';
import {
  ADVISER_SIGNOFF_AREAS,
  GL_BOOKS_STATES,
  LATE_DATE_POLICIES,
  adviserSignoffs,
  glBooks,
} from './schema/gl-books.js';
import * as glPeriodsModule from './schema/gl-periods.js';
import {
  FISCAL_PERIOD_STATUSES,
  FISCAL_YEAR_STATUSES,
  fiscalPeriods,
  fiscalYears,
} from './schema/gl-periods.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0350_posting_contract']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  fiscal_years: fiscalYears,
  fiscal_periods: fiscalPeriods,
  gl_books: glBooks,
  adviser_signoffs: adviserSignoffs,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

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
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    // Split on top-level commas only, so lower("code") stays one column.
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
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
    indexes: config.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns
          .map((c) => ('name' in c ? c.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const m = new RegExp(String.raw`"${constraint}" CHECK \("${column}" in \(([^)]*)\)\)`).exec(
    SQL_TEXT,
  );
  if (!m) throw new Error(`no CHECK ${constraint} on "${column}" in 0350`);
  return (m[1] ?? '').split(',').map((v) => v.trim().replaceAll("'", ''));
}

describe('0350_posting_contract and src/schema/gl-periods.ts, gl-books.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('create the same four tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  // Later migrations edit these 0350 tables; the Drizzle file describes all of them. 0645 (F25) adds
  // fiscal_years.closing_journal_id with its foreign key (period-close-schema.test.ts proves that half).
  const LATER: Record<string, { columns: string[]; constraints: string[] }> = {
    fiscal_years: {
      columns: ['closing_journal_id'],
      constraints: ['fiscal_years_closing_journal_fk'],
    },
  };

  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    const base = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
    const later = LATER[name] ?? { columns: [], constraints: [] };
    const sqlShape = {
      columns: [...base.columns, ...later.columns],
      constraints: [...base.constraints, ...later.constraints],
      indexes: base.indexes,
    };
    expect(sorted(drizzleShape(table))).toEqual(sorted(sqlShape));
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\)/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('gives every new table the tenant rule and leaves posting_events alone', () => {
    const ruled = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(ruled.sort()).toEqual(Object.keys(DRIZZLE).sort());
    expect(SQL_TEXT).not.toContain("enable_tenant_rls('app.posting_events')");
  });

  it('keeps the SQL allow-lists equal to the exported lists', () => {
    expect(checkList('fiscal_years_status_check', 'status')).toEqual([...FISCAL_YEAR_STATUSES]);
    expect(checkList('fiscal_periods_status_check', 'status')).toEqual([...FISCAL_PERIOD_STATUSES]);
    expect(checkList('gl_books_state_check', 'state')).toEqual([...GL_BOOKS_STATES]);
    expect(checkList('gl_books_late_date_policy_check', 'late_date_policy')).toEqual([
      ...LATE_DATE_POLICIES,
    ]);
    expect(checkList('adviser_signoffs_area_check', 'area')).toEqual([...ADVISER_SIGNOFF_AREAS]);
  });

  it('forbids overlapping years and periods per entity with EXCLUDE constraints', () => {
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."fiscal_years" ADD CONSTRAINT "fiscal_years_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);`,
    );
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);`,
    );
  });

  it('exports the new tables from the package and declares no account lists', () => {
    expect(api.fiscalYears).toBe(fiscalYears);
    expect(api.fiscalPeriods).toBe(fiscalPeriods);
    expect(api.glBooks).toBe(glBooks);
    expect(api.adviserSignoffs).toBe(adviserSignoffs);
    for (const module of [glBooksModule, glPeriodsModule]) {
      expect('GL_SIDES' in module).toBe(false);
      expect('GL_ACCOUNT_TYPES' in module).toBe(false);
    }
  });

  it('keeps adviser_signoffs append-only', () => {
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "adviser_signoffs_append_only" BEFORE UPDATE OR DELETE ON "app"."adviser_signoffs"',
    );
    expect(SQL_TEXT).toContain('REVOKE UPDATE, DELETE ON "app"."adviser_signoffs" FROM "bos_app";');
  });

  it('declares the gl_books guard and no SECURITY DEFINER', () => {
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "gl_books_guard" BEFORE UPDATE OR DELETE ON "app"."gl_books"',
    );
    expect(SQL_TEXT).toContain('REVOKE EXECUTE ON FUNCTION "app"."gl_books_guard"() FROM PUBLIC;');
    expect(SQL_TEXT).not.toContain('SECURITY DEFINER');
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
/** bos_app itself, for the test that proves row-level security (the bypass role would skip it). */
let rlsApp: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:posting-contract-test'],
      ['bos.correlation_id', `posting-contract-test:${randomUUID()}`],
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

async function newScope(): Promise<Scope> {
  return createTenantWithEntity(app);
}

async function insertYear(
  scope: Scope,
  label = '2083/84',
  start = '2026-07-17',
  end = '2027-07-16',
): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, label, start, end],
    );
    return rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:posting-contract-test'],
    ['bos.correlation_id', 'posting-contract-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    // Role settings are not inherited: the bypass test role (X-T06) needs the same test actor.
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 1 });
});

afterAll(async () => {
  await app?.end();
  await rlsApp?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the posting contract tables pass the tenancy, audit and tenant-rule checks', () => {
  it('passes checkTenancy() with the strict defaults', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
  });

  it('passes checkAudit()', async () => {
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('passes checkRls() and has the tenant_isolation policy on the four tables', async () => {
    const violations = await checkRls(owner);
    expect(violations, describeRlsViolations(violations)).toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
       WHERE schemaname = 'app' AND policyname = 'tenant_isolation' AND tablename = ANY($1)`,
      [Object.keys(DRIZZLE)],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('hides a fiscal year of one tenant from another', async () => {
    const a = await newScope();
    const b = await newScope();
    await insertYear(a);
    const count = (scope: Scope) =>
      inTx(rlsApp, scope, async (c) => {
        const { rows } = await c.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.fiscal_years',
        );
        return rows[0]?.n;
      });
    expect(await count(b)).toBe(0);
    expect(await count(a)).toBe(1);
  });
});

/** A second legal entity of `scope`'s tenant, as a scope of its own. */
async function insertEntity(scope: Scope): Promise<Scope> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, scope.tenantId, `E-${id}`],
  );
  return { ...scope, organizationId: id };
}

const check = (constraint: string) => ({ code: '23514', constraint });
const excl = (constraint: string) => ({ code: '23P01', constraint });

interface PeriodRow {
  no?: number;
  bsMonth?: number;
  name?: string;
  start?: string;
  end?: string;
  status?: 'open' | 'soft_closed' | 'hard_closed';
  userId?: string | null;
}

/** A period of `yearId`; a closed status sets the matching close timestamps and user. */
async function insertPeriod(scope: Scope, yearId: string, row: PeriodRow = {}): Promise<string> {
  const status = row.status ?? 'open';
  const userId = row.userId ?? null;
  const soft = status === 'open' ? [null, null] : [new Date(), userId];
  const hard = status === 'hard_closed' ? [new Date(), userId] : [null, null];
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name,
         start_date, end_date, status, soft_closed_at, soft_closed_by, hard_closed_at, hard_closed_by)
       VALUES ($1, $2, $3, $4, 2083, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        yearId,
        row.no ?? 1,
        row.bsMonth ?? 4,
        row.name ?? 'Shrawan 2083',
        row.start ?? '2026-07-17',
        row.end ?? '2026-08-16',
        status,
        ...soft,
        ...hard,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

async function staffUser(scope: Scope): Promise<string> {
  const { userId } = await createStaffUser(app, scope);
  return userId;
}

describe('periods and years refuse overlaps and broken states', () => {
  it('refuses an overlapping fiscal year in one entity and allows it in another', async () => {
    const scope = await newScope();
    await insertYear(scope);
    await expect(insertYear(scope, '2084/85', '2027-07-01', '2028-07-15')).rejects.toMatchObject(
      excl('fiscal_years_no_overlap'),
    );
    const other = await insertEntity(scope);
    await expect(insertYear(other)).resolves.toEqual(expect.any(String));
  });

  it('refuses an overlapping period', async () => {
    const scope = await newScope();
    const yearId = await insertYear(scope);
    await insertPeriod(scope, yearId);
    await expect(
      insertPeriod(scope, yearId, {
        no: 2,
        bsMonth: 5,
        name: 'Bhadra 2083',
        start: '2026-08-10',
        end: '2026-09-16',
      }),
    ).rejects.toMatchObject(excl('fiscal_periods_no_overlap'));
  });

  it('refuses a bad label, period number 13 and an end before the start', async () => {
    const scope = await newScope();
    await expect(insertYear(scope, '2083-84')).rejects.toMatchObject(
      check('fiscal_years_label_check'),
    );
    const yearId = await insertYear(scope);
    await expect(insertPeriod(scope, yearId, { no: 13 })).rejects.toMatchObject(
      check('fiscal_periods_period_no_check'),
    );
    await expect(insertYear(scope, '2085/86', '2029-07-16', '2028-07-17')).rejects.toMatchObject(
      check('fiscal_years_dates_check'),
    );
  });

  it('ties close timestamps to the status', async () => {
    const scope = await newScope();
    const yearId = await insertYear(scope);
    const error = await inTx(app, scope, (c) =>
      c.query(
        `INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month,
           name, start_date, end_date, status)
         VALUES ($1, $2, $3, 1, 2083, 4, 'Shrawan 2083', '2026-07-17', '2026-08-16', 'hard_closed')`,
        [scope.tenantId, scope.organizationId, yearId],
      ),
    ).catch((e: unknown) => e as { code?: string; constraint?: string });
    expect(error).toMatchObject({ code: '23514' });
    expect(['fiscal_periods_soft_closed_check', 'fiscal_periods_hard_closed_check']).toContain(
      (error as { constraint?: string }).constraint,
    );
    const userId = await staffUser(scope);
    await expect(insertPeriod(scope, yearId, { status: 'hard_closed', userId })).resolves.toEqual(
      expect.any(String),
    );
  });
});

/** A gl_books row; opened_at and opened_by are set only when the state is live. */
async function insertBooks(
  scope: Scope,
  { state = 'setup', userId = null }: { state?: string; userId?: string | null } = {},
): Promise<void> {
  const live = state === 'live';
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [scope.tenantId, scope.organizationId, state, live ? new Date() : null, live ? userId : null],
    ),
  );
}

describe('gl_books only moves forward', () => {
  it('refuses live books without an opener', async () => {
    const scope = await newScope();
    await expect(
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.gl_books (tenant_id, organization_id, state) VALUES ($1, $2, 'live')`,
          [scope.tenantId, scope.organizationId],
        ),
      ),
    ).rejects.toMatchObject(check('gl_books_live_check'));
  });

  it('keeps gl_books moving forward only', async () => {
    const scope = await newScope();
    const userId = await staffUser(scope);
    await insertBooks(scope, { state: 'trial' });
    const run = (text: string, params: unknown[] = []) =>
      inTx(app, scope, (c) => c.query(text, [scope.tenantId, ...params]));
    await expect(run('DELETE FROM app.gl_books WHERE tenant_id = $1')).rejects.toMatchObject(
      check('gl_books_no_delete'),
    );
    await expect(
      run(`UPDATE app.gl_books SET state = 'setup' WHERE tenant_id = $1`),
    ).rejects.toMatchObject(check('gl_books_state_backwards'));
    await run('UPDATE app.gl_books SET current_generation = 3 WHERE tenant_id = $1');
    await expect(
      run('UPDATE app.gl_books SET current_generation = 2 WHERE tenant_id = $1'),
    ).rejects.toMatchObject(check('gl_books_generation_backwards'));
    await run(
      `UPDATE app.gl_books SET stock_valuation_start_date = '2026-08-01' WHERE tenant_id = $1`,
    );
    await expect(
      run(`UPDATE app.gl_books SET stock_valuation_start_date = '2026-09-01' WHERE tenant_id = $1`),
    ).rejects.toMatchObject(check('gl_books_stock_valuation_start_fixed'));
    await run(
      `UPDATE app.gl_books SET state = 'live', opened_at = now(), opened_by = $2,
         books_start_date = '2026-07-17' WHERE tenant_id = $1`,
      [userId],
    );
    await expect(
      run(`UPDATE app.gl_books SET books_start_date = '2026-08-17' WHERE tenant_id = $1`),
    ).rejects.toMatchObject(check('gl_books_books_start_fixed'));
    // R-70 C: the row stays with its entity, even when another entity of the tenant has no books row.
    const other = await insertEntity(scope);
    await expect(
      run('UPDATE app.gl_books SET organization_id = $2 WHERE tenant_id = $1', [
        other.organizationId,
      ]),
    ).rejects.toMatchObject(check('gl_books_entity_fixed'));
  });
});

const DENIED = { code: '42501' };

describe('adviser sign-offs are append-only', () => {
  it('refuses UPDATE and DELETE of adviser_signoffs to bos_app', async () => {
    const scope = await newScope();
    await expect(
      inTx(app, scope, (c) => c.query(`UPDATE app.adviser_signoffs SET note = 'x' WHERE false`)),
    ).rejects.toMatchObject(DENIED);
    await expect(
      inTx(app, scope, (c) => c.query('DELETE FROM app.adviser_signoffs WHERE false')),
    ).rejects.toMatchObject(DENIED);
  });
});

const dup = (constraint: string) => ({ code: '23505', constraint });
const fk = (constraint: string) => ({ code: '23503', constraint });

interface EventRow {
  schemaVersion?: number;
  accountingDate?: string | null;
  reversesEventId?: string | null;
  event?: string;
}

async function insertEvent(scope: Scope, row: EventRow = {}): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, schema_version,
         accounting_date, reverses_event_id) VALUES ($1, $2, 'tax_invoice', $3, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        randomUUID(),
        row.event ?? 'invoice_issued',
        row.schemaVersion ?? 1,
        row.accountingDate ?? null,
        row.reversesEventId ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

describe('posting_events accepts v2 rows and one reversal per event', () => {
  it('accepts a v2 event with a date, refuses one without, and allows one reversal per event', async () => {
    const scope = await newScope();
    const v2 = { schemaVersion: 2, accountingDate: '2026-11-09' };
    const first = await insertEvent(scope, { ...v2, event: 'finance.year.closed' });
    await expect(
      insertEvent(scope, { schemaVersion: 2, accountingDate: null }),
    ).rejects.toMatchObject(check('posting_events_accounting_date_check'));
    await expect(insertEvent(scope, { ...v2, schemaVersion: 3 })).rejects.toMatchObject(
      check('posting_events_schema_version_check'),
    );
    await expect(insertEvent(scope, { ...v2, reversesEventId: first })).resolves.toEqual(
      expect.any(String),
    );
    await expect(insertEvent(scope, { ...v2, reversesEventId: first })).rejects.toMatchObject(
      dup('posting_events_tenant_reverses_unique'),
    );
    await expect(
      insertEvent(scope, { ...v2, reversesEventId: randomUUID() }),
    ).rejects.toMatchObject(fk('posting_events_reverses_fk'));
  });
});
