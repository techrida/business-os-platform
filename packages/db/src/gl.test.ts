// Integration tests for 0520_gl_core and 0521_gl_core_rules (P7 unit F03) on a real, empty postgres started by
// Testcontainers (needs Docker). Run with: pnpm --filter @bos/db exec vitest run src/gl.test.ts
//
// What the ledger core must hold, written as bos_app (the API's role) unless a case says "owner":
//   * the migrations apply, and checkTenancy() (strict), checkAudit() and checkRls() find nothing; one tenant never
//     sees another tenant's journal;
//   * a journal names its posting event, one journal per event, generation and revision, one reversal per journal;
//   * a line has exactly one side above zero, and its accounting date and generation equal its header's;
//   * at commit, a journal has at least 2 lines and its debits equal its credits (deferred, so a transaction may pass
//     through an unbalanced state);
//   * journals and journal_lines are append-only, and a line is written in its journal's transaction;
//   * no journal lands in a hard-closed period of live books, except a closing journal;
//   * a line's account is in the journal's entity, postable, active and effective on the date, and a control account
//     refuses a manual journal line;
//   * an account is never deleted, its type, code and is_control are fixed once it has a line, and an account with
//     children is not made postable.
//
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the tenant and acting
// entity set per transaction like withTx (the tenant policy refuses a write without bos.tenant_id).
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const GL_TABLES = [
  'gl_accounts',
  'gl_account_roles',
  'gl_account_links',
  'journals',
  'journal_lines',
] as const;

const DATE = '2026-11-09';
const DENIED = { code: '42501' };
const check = (constraint: string) => ({ code: '23514', constraint });
const fk = (constraint: string) => ({ code: '23503', constraint });
const dup = (constraint: string) => ({ code: '23505', constraint });
/** The tenant's audit chain lock, as audit.append and withTx take it. */
const AUDIT_LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('audit.chain:' || $1::uuid::text, 0))`;

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
/** A bos_app connection that only reads pg_stat_activity, so it never waits behind the writers it watches. */
let watcher: Pool;
/** bos_app itself, for the tests that prove row-level security (the bypass role would skip it). */
let rlsApp: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface AccountInput {
  code: string;
  type: string;
  normalSide: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  isPostable: boolean;
  isControl: boolean;
  parentId: string | null;
  status: string;
}

interface JournalInput {
  type: string;
  date: string;
  generation: number;
  revision: number;
  eventId: string | null;
  fiscalPeriodId: string | null;
  reversesJournalId: string | null;
  total: string;
}

interface LineInput {
  accountId: string;
  debit: string;
  credit: string;
  date?: string;
  generation?: number;
}

const dr = (accountId: string, amount: string): LineInput => ({
  accountId,
  debit: amount,
  credit: '0',
});
const cr = (accountId: string, amount: string): LineInput => ({
  accountId,
  debit: '0',
  credit: amount,
});

/** Sets the actor, tenant and acting entity for the open transaction on `c` (like withTx). */
async function setScope(c: PoolClient, scope: Scope): Promise<void> {
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-test'],
    ['bos.correlation_id', `gl-test:${randomUUID()}`],
    ['bos.tenant_id', scope.tenantId],
    ['bos.organization_id', scope.organizationId],
  ]) {
    await c.query('SELECT set_config($1, $2, true)', [key, value]);
  }
}

/** Runs fn in one transaction on `pool`, with the actor, tenant and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await setScope(c, scope);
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

function firstId(result: { rows: { id: string }[] }): string {
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('no row returned');
  return id;
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(app);
  return { tenantId, organizationId };
}

/** A second legal entity of `tenantId`. */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, tenantId, `E-${id}`],
  );
  return id;
}

async function insertAccount(scope: Scope, input: Partial<AccountInput> = {}): Promise<string> {
  const a: AccountInput = {
    code: `A-${randomUUID().slice(0, 8)}`,
    type: 'asset',
    normalSide: 'debit',
    effectiveFrom: '2026-07-17',
    effectiveTo: null,
    isPostable: true,
    isControl: false,
    parentId: null,
    status: 'active',
    ...input,
  };
  return inTx(app, scope, async (c) =>
    firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from,
            effective_to, is_postable, is_control, parent_id, status, retired_at)
          VALUES ($1, $2, $3, 'Test account', $4, $5, $6, $7, $8, $9, $10, $11,
            CASE WHEN $11 = 'retired' THEN now() END)
          RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          a.code,
          a.type,
          a.normalSide,
          a.effectiveFrom,
          a.effectiveTo,
          a.isPostable,
          a.isControl,
          a.parentId,
          a.status,
        ],
      ),
    ),
  );
}

async function insertEvent(c: PoolClient, scope: Scope): Promise<string> {
  return firstId(
    await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event)
        VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued') RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID()],
    ),
  );
}

async function insertJournal(
  c: PoolClient,
  scope: Scope,
  input: Partial<JournalInput> = {},
): Promise<string> {
  const j: JournalInput = {
    type: 'system',
    date: DATE,
    generation: 1,
    revision: 1,
    eventId: null,
    fiscalPeriodId: null,
    reversesJournalId: null,
    total: '100.00',
    ...input,
  };
  const eventId = j.eventId ?? (await insertEvent(c, scope));
  // The journal names its event's source document (journals_source_match_check); an unknown event gets a fresh id.
  const event = await c.query<{ source_type: string; source_id: string }>(
    `SELECT source_type, source_id FROM app.posting_events
      WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
    [scope.tenantId, scope.organizationId, eventId],
  );
  const sourceType = event.rows[0]?.source_type ?? 'tax_invoice';
  const sourceId = event.rows[0]?.source_id ?? randomUUID();
  return firstId(
    await c.query<{ id: string }>(
      `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, revision, fiscal_period_id,
          accounting_date, document_date, journal_type, reverses_journal_id, source_type, source_id, total_npr)
        VALUES ($1, $2, $4, $5, $6, $7, $8, $8, $9, $10, $12, $3, $11) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        sourceId,
        j.generation,
        eventId,
        j.revision,
        j.fiscalPeriodId,
        j.date,
        j.type,
        j.reversesJournalId,
        j.total,
        sourceType,
      ],
    ),
  );
}

async function insertLine(
  c: PoolClient,
  scope: Scope,
  journalId: string,
  lineNo: number,
  line: LineInput,
  header: { date: string; generation: number },
): Promise<string> {
  return firstId(
    await c.query<{ id: string }>(
      `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr,
          credit_npr, currency, amount, fx_rate, accounting_date, generation)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', greatest($6::numeric, $7::numeric, 0), 1, $8, $9) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        journalId,
        lineNo,
        line.accountId,
        line.debit,
        line.credit,
        line.date ?? header.date,
        line.generation ?? header.generation,
      ],
    ),
  );
}

/** Header and lines in one transaction; a deferred rule raises at the COMMIT, and inTx rethrows it. */
async function post(
  scope: Scope,
  lines: LineInput[],
  input: Partial<JournalInput> = {},
): Promise<string> {
  const header = { date: input.date ?? DATE, generation: input.generation ?? 1 };
  return inTx(app, scope, async (c) => {
    const journal = await insertJournal(c, scope, input);
    for (const [i, line] of lines.entries()) {
      await insertLine(c, scope, journal, i + 1, line, header);
    }
    return journal;
  });
}

/** A fresh tenant with two plain accounts `a` and `b`. */
async function twoAccounts(): Promise<{ scope: Scope; a: string; b: string }> {
  const scope = await newScope();
  return { scope, a: await insertAccount(scope), b: await insertAccount(scope) };
}

/** An open transaction on its own connection, for interleaving two writers. The caller ends it. */
async function openTx(scope: Scope): Promise<PoolClient> {
  const c = await app.connect();
  await c.query('BEGIN');
  await setScope(c, scope);
  return c;
}

/** Resolves once a bos_app session of this test database waits on a lock inside a statement that starts with `prefix`. */
async function waitUntilBlocked(prefix: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await watcher.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'
          AND query LIKE $1`,
      [`${prefix}%`],
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`no session is blocked on: ${prefix}`);
}

/** A fresh tenant whose period Shrawan 2083 (2026-07-17 to 2026-08-16) is hard-closed and Bhadra 2083 is open, with
 * books in `state`. */
async function closedPeriod(
  state: 'live' | 'trial',
): Promise<{ scope: Scope; fiscalPeriodId: string; openPeriodId: string; userId: string }> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  const scope = { tenantId, organizationId };
  const ids = await inTx(app, scope, async (c) => {
    const year = firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
          VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
        [tenantId, organizationId],
      ),
    );
    const period = firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month,
            name, start_date, end_date, status, soft_closed_at, soft_closed_by, hard_closed_at, hard_closed_by)
          VALUES ($1, $2, $3, 1, 2083, 4, 'Shrawan 2083', '2026-07-17', '2026-08-16', 'hard_closed', now(), $4,
            now(), $4)
          RETURNING id`,
        [tenantId, organizationId, year, userId],
      ),
    );
    await c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, opened_at, opened_by)
        VALUES ($1, $2, $3, 1, now(), $4)
        ON CONFLICT (tenant_id, organization_id) DO UPDATE SET state = EXCLUDED.state, current_generation = 1,
          opened_at = EXCLUDED.opened_at, opened_by = EXCLUDED.opened_by`,
      [tenantId, organizationId, state, userId],
    );
    const open = firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month,
            name, start_date, end_date)
          VALUES ($1, $2, $3, 2, 2083, 5, 'Bhadra 2083', '2026-08-17', '2026-09-16')
          RETURNING id`,
        [tenantId, organizationId, year],
      ),
    );
    return { period, open };
  });
  return { scope, fiscalPeriodId: ids.period, openPeriodId: ids.open, userId };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-test'],
    ['bos.correlation_id', 'gl-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    // Role settings are not inherited: the bypass test role (X-T06) needs the same test actor.
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appBypassUrl, max: 2 });
  watcher = new Pool({ connectionString: testDb.appBypassUrl, max: 1 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 1 });
});

afterAll(async () => {
  await watcher?.end();
  await rlsApp?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0520_gl_core and 0521_gl_core_rules on a migrated database', () => {
  it('creates the five ledger core tables', async () => {
    const { rows } = await owner.query<{ name: string; oid: string | null }>(
      `SELECT t AS name, to_regclass('app.' || t)::text AS oid FROM unnest($1::text[]) AS t`,
      [[...GL_TABLES]],
    );
    expect(rows.filter((r) => r.oid === null).map((r) => r.name)).toEqual([]);
  });

  it('passes checkTenancy() with the strict defaults', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
  });

  it('passes checkAudit()', async () => {
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('passes checkRls() and has the tenant_isolation policy on the five tables', async () => {
    const violations = await checkRls(owner);
    expect(violations, describeRlsViolations(violations)).toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
        WHERE schemaname = 'app' AND policyname = 'tenant_isolation' AND tablename = ANY($1)`,
      [[...GL_TABLES]],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual([...GL_TABLES].sort());
  });

  it('hides a journal of one tenant from another tenant', async () => {
    const scopeA = await newScope();
    const a = await insertAccount(scopeA);
    const b = await insertAccount(scopeA);
    const journal = await post(scopeA, [dr(a, '100.00'), cr(b, '100.00')]);
    const scopeB = await newScope();
    const count = (scope: Scope) =>
      inTx(rlsApp, scope, async (c) => {
        const { rows } = await c.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.journals WHERE id = $1',
          [journal],
        );
        return rows[0]?.n;
      });
    expect(await count(scopeB)).toBe(0);
    expect(await count(scopeA)).toBe(1);
  });

  it('posts a balanced journal of two lines', async () => {
    const { scope, a, b } = await twoAccounts();
    const journal = await post(scope, [dr(a, '100.00'), cr(b, '100.00')]);
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.journal_lines WHERE journal_id = $1',
      [journal],
    );
    expect(rows[0]?.n).toBe(2);
    const matched = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.journals j
         JOIN app.posting_events e
           ON e.id = j.posting_event_id AND e.source_type = j.source_type AND e.source_id = j.source_id
        WHERE j.id = $1`,
      [journal],
    );
    expect(matched.rows[0]?.n).toBe(1);
  });

  it('refuses a journal without a posting event', async () => {
    const scope = await newScope();
    await expect(
      inTx(app, scope, (c) => insertJournal(c, scope, { eventId: randomUUID() })),
    ).rejects.toMatchObject(fk('journals_posting_event_fk'));
  });

  it('refuses a line with a negative amount on the other side even when the totals balance', async () => {
    const { scope, a, b } = await twoAccounts();
    // Debits 150.00 - 50.00 = 100.00, credits 100.00.
    await expect(
      post(scope, [
        { accountId: a, debit: '150.00', credit: '0' },
        { accountId: b, debit: '-50.00', credit: '100.00' },
      ]),
    ).rejects.toMatchObject(check('journal_lines_amounts_check'));
  });

  it('refuses a line with both sides zero, both sides above zero, or a null side', async () => {
    const { scope, a } = await twoAccounts();
    await expect(post(scope, [{ accountId: a, debit: '0', credit: '0' }])).rejects.toMatchObject(
      check('journal_lines_amounts_check'),
    );
    await expect(
      post(scope, [{ accountId: a, debit: '100.00', credit: '100.00' }]),
    ).rejects.toMatchObject(check('journal_lines_amounts_check'));
    await expect(
      inTx(app, scope, async (c) => {
        const journal = await insertJournal(c, scope);
        await c.query(
          `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr,
              credit_npr, currency, amount, fx_rate, accounting_date, generation)
            VALUES ($1, $2, $3, 1, $4, NULL, '100.00', 'NPR', '100.00', 1, $5, 1)`,
          [scope.tenantId, scope.organizationId, journal, a, DATE],
        );
      }),
    ).rejects.toMatchObject({ code: '23502' });
  });

  it('refuses a line dated differently from its header even when the totals balance', async () => {
    const { scope, a, b } = await twoAccounts();
    await expect(
      post(scope, [dr(a, '100.00'), { ...cr(b, '100.00'), date: '2026-11-10' }]),
    ).rejects.toMatchObject(fk('journal_lines_journal_fk'));
  });

  it('refuses a line in another generation than its header even when the totals balance', async () => {
    const { scope, a, b } = await twoAccounts();
    await expect(
      post(scope, [dr(a, '100.00'), { ...cr(b, '100.00'), generation: 2 }]),
    ).rejects.toMatchObject(fk('journal_lines_journal_fk'));
  });

  it("refuses a line on another entity's account", async () => {
    const { scope, a } = await twoAccounts();
    const entityB = await insertEntity(scope.tenantId);
    const x = await insertAccount({ tenantId: scope.tenantId, organizationId: entityB });
    await expect(post(scope, [dr(a, '100.00'), cr(x, '100.00')])).rejects.toMatchObject(
      fk('journal_lines_gl_account_fk'),
    );
  });

  it('refuses a second journal for the same event, generation and revision, and accepts revision 2', async () => {
    const { scope, a, b } = await twoAccounts();
    const eventId = await inTx(app, scope, (c) => insertEvent(c, scope));
    const lines = [dr(a, '100.00'), cr(b, '100.00')];
    await expect(post(scope, lines, { eventId })).resolves.toEqual(expect.any(String));
    await expect(post(scope, lines, { eventId })).rejects.toMatchObject(
      dup('journals_tenant_org_event_generation_revision_unique'),
    );
    await expect(post(scope, lines, { eventId, revision: 2 })).resolves.toEqual(expect.any(String));
  });

  it('refuses a second reversal of one journal, and a reverses link on a journal that is not a reversal', async () => {
    const { scope, a, b } = await twoAccounts();
    const lines = [dr(a, '100.00'), cr(b, '100.00')];
    const journal = await post(scope, lines);
    const reversal = [cr(a, '100.00'), dr(b, '100.00')];
    await expect(
      post(scope, reversal, { type: 'reversal', reversesJournalId: journal }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      post(scope, reversal, { type: 'reversal', reversesJournalId: journal }),
    ).rejects.toMatchObject(dup('journals_tenant_reverses_unique'));
    const other = await post(scope, lines);
    await expect(
      post(scope, reversal, { type: 'system', reversesJournalId: other }),
    ).rejects.toMatchObject(check('journals_reversal_check'));
  });

  it('refuses a journal number without seq and fiscal year', async () => {
    const scope = await newScope();
    await expect(
      inTx(app, scope, async (c) => {
        const eventId = await insertEvent(c, scope);
        await c.query(
          `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, accounting_date,
              document_date, journal_type, source_type, source_id, total_npr, number)
            SELECT $1, $2, 1, $3, $4, $4, 'system', e.source_type, e.source_id, '100.00', 'JV-2083/84-00001'
              FROM app.posting_events e WHERE e.id = $3`,
          [scope.tenantId, scope.organizationId, eventId, DATE],
        );
      }),
    ).rejects.toMatchObject(check('journals_number_complete_check'));
  });

  it('keeps an account code unique per entity, ignoring case, and free in another entity', async () => {
    const scope = await newScope();
    await insertAccount(scope, { code: 'Cash-1' });
    await expect(insertAccount(scope, { code: 'CASH-1' })).rejects.toMatchObject(
      dup('gl_accounts_tenant_org_code_unique'),
    );
    const entityB = await insertEntity(scope.tenantId);
    await expect(
      insertAccount({ tenantId: scope.tenantId, organizationId: entityB }, { code: 'CASH-1' }),
    ).resolves.toEqual(expect.any(String));
  });

  it('keeps a role row append-only and one row per role and date', async () => {
    const { scope, a } = await twoAccounts();
    const insertRole = () =>
      inTx(app, scope, async (c) =>
        firstId(
          await c.query<{ id: string }>(
            `INSERT INTO app.gl_account_roles (tenant_id, organization_id, role_key, gl_account_id, effective_from)
              VALUES ($1, $2, 'cash', $3, '2026-07-17') RETURNING id`,
            [scope.tenantId, scope.organizationId, a],
          ),
        ),
      );
    const role = await insertRole();
    await expect(insertRole()).rejects.toMatchObject(
      dup('gl_account_roles_tenant_org_role_from_unique'),
    );
    for (const sql of [
      `UPDATE app.gl_account_roles SET effective_from = '2026-08-01' WHERE id = $1`,
      'DELETE FROM app.gl_account_roles WHERE id = $1',
    ]) {
      await expect(
        inTx(app, scope, (c) => c.query(sql, [role])),
        sql,
      ).rejects.toMatchObject(DENIED);
    }
    await expect(
      owner.query('DELETE FROM app.gl_account_roles WHERE id = $1', [role]),
    ).rejects.toMatchObject(check('gl_account_roles_append_only'));
  });

  it('refuses an unbalanced journal at commit', async () => {
    const { scope, a, b } = await twoAccounts();
    await expect(post(scope, [dr(a, '100.00'), cr(b, '60.00')])).rejects.toMatchObject(
      check('journal_lines_balanced_check'),
    );
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.journals WHERE organization_id = $1',
      [scope.organizationId],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('refuses a journal with one line', async () => {
    const { scope, a } = await twoAccounts();
    const error = (await post(scope, [dr(a, '100.00')]).catch((e: unknown) => e)) as {
      code?: string;
      constraint?: string;
    };
    expect(error.code).toBe('23514');
    expect(['journals_has_lines_check', 'journal_lines_count_check']).toContain(error.constraint);
  });

  it('refuses a journal with no lines', async () => {
    const scope = await newScope();
    await expect(post(scope, [])).rejects.toMatchObject(check('journals_has_lines_check'));
  });

  it('refuses UPDATE and DELETE of journals and journal_lines to bos_app (42501)', async () => {
    const { scope, a, b } = await twoAccounts();
    const journal = await post(scope, [dr(a, '100.00'), cr(b, '100.00')]);
    for (const sql of [
      `UPDATE app.journals SET memo = 'x' WHERE id = $1`,
      'DELETE FROM app.journals WHERE id = $1',
      `UPDATE app.journal_lines SET memo = 'x' WHERE journal_id = $1`,
      'DELETE FROM app.journal_lines WHERE journal_id = $1',
    ]) {
      await expect(
        inTx(app, scope, (c) => c.query(sql, [journal])),
        sql,
      ).rejects.toMatchObject(DENIED);
    }
  });

  it('refuses them by trigger too, even for the owner (23514)', async () => {
    const { scope, a, b } = await twoAccounts();
    const journal = await post(scope, [dr(a, '100.00'), cr(b, '100.00')]);
    await expect(
      owner.query(`UPDATE app.journals SET memo = 'x' WHERE id = $1`, [journal]),
    ).rejects.toMatchObject(check('journals_append_only'));
    await expect(
      owner.query('DELETE FROM app.journal_lines WHERE journal_id = $1', [journal]),
    ).rejects.toMatchObject(check('journal_lines_append_only'));
  });

  it('refuses a line added to a journal in a later transaction', async () => {
    const { scope, a, b } = await twoAccounts();
    const journal = await post(scope, [dr(a, '100.00'), cr(b, '100.00')]);
    await expect(
      inTx(app, scope, (c) =>
        insertLine(c, scope, journal, 3, dr(a, '10.00'), { date: DATE, generation: 1 }),
      ),
    ).rejects.toMatchObject(check('journal_lines_same_transaction_check'));
  });

  it('refuses a journal in a hard-closed period of live books', async () => {
    const { scope, fiscalPeriodId } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], { date: '2026-07-20', fiscalPeriodId }),
    ).rejects.toMatchObject(check('journals_period_guard_check'));
  });

  it('refuses a line on an account that is not postable', async () => {
    const { scope, b } = await twoAccounts();
    const p = await insertAccount(scope, { isPostable: false });
    await expect(post(scope, [dr(p, '100.00'), cr(b, '100.00')])).rejects.toMatchObject(
      check('journal_lines_account_postable_check'),
    );
  });

  it('refuses a line on a retired account', async () => {
    const { scope, b } = await twoAccounts();
    const retired = await insertAccount(scope, { status: 'retired' });
    await expect(post(scope, [dr(retired, '100.00'), cr(b, '100.00')])).rejects.toMatchObject(
      check('journal_lines_account_active_check'),
    );
  });

  it("refuses a line dated outside the account's effective range", async () => {
    const { scope, b } = await twoAccounts();
    const later = await insertAccount(scope, { effectiveFrom: '2026-12-01' });
    await expect(post(scope, [dr(later, '100.00'), cr(b, '100.00')])).rejects.toMatchObject(
      check('journal_lines_account_effective_check'),
    );
    // effective_to is exclusive: an account ending on 2026-11-09 refuses a line dated 2026-11-09.
    const ended = await insertAccount(scope, { effectiveTo: '2026-11-09' });
    await expect(
      post(scope, [dr(ended, '100.00'), cr(b, '100.00')], { date: '2026-11-09' }),
    ).rejects.toMatchObject(check('journal_lines_account_effective_check'));
  });

  it('refuses a manual journal line on a control account', async () => {
    const { scope, b } = await twoAccounts();
    const k = await insertAccount(scope, { isControl: true });
    await expect(
      post(scope, [dr(k, '100.00'), cr(b, '100.00')], { type: 'manual' }),
    ).rejects.toMatchObject(check('journal_lines_control_account_check'));
  });

  it('refuses DELETE of an account', async () => {
    const { scope, a } = await twoAccounts();
    await expect(
      inTx(app, scope, (c) => c.query('DELETE FROM app.gl_accounts WHERE id = $1', [a])),
    ).rejects.toMatchObject(check('gl_accounts_no_delete'));
  });

  it('freezes type, code and is_control once the account has a journal line', async () => {
    const { scope, a, b } = await twoAccounts();
    await post(scope, [dr(a, '100.00'), cr(b, '100.00')]);
    for (const sql of [
      `UPDATE app.gl_accounts SET code = 'NEW-1' WHERE id = $1`,
      `UPDATE app.gl_accounts SET type = 'liability' WHERE id = $1`,
      'UPDATE app.gl_accounts SET is_control = true WHERE id = $1',
    ]) {
      await expect(
        inTx(app, scope, (c) => c.query(sql, [a])),
        sql,
      ).rejects.toMatchObject(check('gl_accounts_frozen'));
    }
  });

  it('refuses making an account postable while it has child accounts', async () => {
    const scope = await newScope();
    const parent = await insertAccount(scope, { isPostable: false });
    await insertAccount(scope, { parentId: parent });
    await expect(
      inTx(app, scope, (c) =>
        c.query('UPDATE app.gl_accounts SET is_postable = true WHERE id = $1', [parent]),
      ),
    ).rejects.toMatchObject(check('gl_accounts_parent_not_postable'));
  });

  it('lets a transaction pass through an unbalanced state and commit once it balances', async () => {
    const { scope, a, b } = await twoAccounts();
    await expect(post(scope, [dr(a, '100.00'), cr(b, '60.00'), cr(b, '40.00')])).resolves.toEqual(
      expect.any(String),
    );
  });

  it('accepts a closing journal in a hard-closed period of live books', async () => {
    const { scope, fiscalPeriodId } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], {
        type: 'closing',
        date: '2026-07-20',
        fiscalPeriodId,
      }),
    ).resolves.toEqual(expect.any(String));
  });

  it('accepts a journal in a hard-closed period while the books are in trial, a system journal on a control account, and a rename of a used account', async () => {
    const { scope, fiscalPeriodId } = await closedPeriod('trial');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], { date: '2026-07-20', fiscalPeriodId }),
    ).resolves.toEqual(expect.any(String));
    const k = await insertAccount(scope, { isControl: true });
    await expect(
      post(scope, [dr(k, '100.00'), cr(b, '100.00')], { type: 'system' }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.gl_accounts SET name = 'Renamed' WHERE id = $1`, [a]),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('refuses NaN in a debit, credit, amount, FX rate or journal total', async () => {
    const { scope, a, b } = await twoAccounts();
    // One NaN field per line, every other field finite, so each column is refused on its own.
    for (const [debit, credit, amount, fxRate] of [
      ['NaN', '0', '100.00', '1'],
      ['0', 'NaN', '100.00', '1'],
      ['100.00', '0', 'NaN', '1'],
      ['100.00', '0', '100.00', 'NaN'],
    ]) {
      await expect(
        inTx(app, scope, async (c) => {
          const journal = await insertJournal(c, scope);
          await c.query(
            `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr,
                credit_npr, currency, amount, fx_rate, accounting_date, generation)
              VALUES ($1, $2, $3, 1, $4, $5, $6, 'NPR', $7, $8, $9, 1)`,
            [scope.tenantId, scope.organizationId, journal, a, debit, credit, amount, fxRate, DATE],
          );
        }),
        `debit ${debit}, credit ${credit}, amount ${amount}, fx_rate ${fxRate}`,
      ).rejects.toMatchObject(check('journal_lines_finite_check'));
    }
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], { total: 'NaN' }),
    ).rejects.toMatchObject(check('journals_total_npr_check'));
  });

  it('refuses a balanced journal whose header total differs from the debit sum', async () => {
    const { scope, a, b } = await twoAccounts();
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], { total: '1.00' }),
    ).rejects.toMatchObject(check('journal_lines_total_check'));
  });

  it("refuses a period id whose dates do not contain the journal's accounting date", async () => {
    const { scope, openPeriodId } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], {
        date: '2026-07-20',
        fiscalPeriodId: openPeriodId,
      }),
    ).rejects.toMatchObject(check('journals_fiscal_period_date_check'));
  });

  it('refuses a journal with no period id dated in a hard-closed month of live books', async () => {
    const { scope } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    await expect(
      post(scope, [dr(a, '100.00'), cr(b, '100.00')], { date: '2026-07-20' }),
    ).rejects.toMatchObject(check('journals_period_guard_check'));
  });

  it('makes an is_control change wait for a first posting on the account, then refuses it', async () => {
    const { scope, a, b } = await twoAccounts();
    const header = { date: DATE, generation: 1 };
    const posting = await openTx(scope);
    try {
      const journal = await insertJournal(posting, scope, { type: 'manual' });
      await insertLine(posting, scope, journal, 1, dr(a, '100.00'), header);
      await insertLine(posting, scope, journal, 2, cr(b, '100.00'), header);
      const edit = inTx(app, scope, (c) =>
        c.query('UPDATE app.gl_accounts SET is_control = true WHERE id = $1', [a]),
      );
      void edit.catch(() => undefined);
      await waitUntilBlocked('UPDATE app.gl_accounts SET is_control');
      await posting.query('COMMIT');
      await expect(edit).rejects.toMatchObject(check('gl_accounts_frozen'));
    } finally {
      await posting.query('ROLLBACK');
      posting.release();
    }
  });

  it('refuses an is_control change made between a journal header and its first line, without a deadlock', async () => {
    const { scope, a, b } = await twoAccounts();
    const header = { date: DATE, generation: 1 };
    const posting = await openTx(scope);
    try {
      const journal = await insertJournal(posting, scope, { type: 'manual' });
      const edit = inTx(app, scope, (c) =>
        c.query('UPDATE app.gl_accounts SET is_control = true WHERE id = $1', [a]),
      );
      void edit.catch(() => undefined);
      await waitUntilBlocked('UPDATE app.gl_accounts SET is_control');
      await insertLine(posting, scope, journal, 1, dr(a, '100.00'), header);
      await insertLine(posting, scope, journal, 2, cr(b, '100.00'), header);
      await posting.query('COMMIT');
      await expect(edit).rejects.toMatchObject(check('gl_accounts_frozen'));
    } finally {
      await posting.query('ROLLBACK');
      posting.release();
    }
  });

  it('refuses a journal that started while its period was being hard-closed', async () => {
    const { scope, openPeriodId, userId } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    // The event exists first, so the journal header is the posting's first audited write.
    const eventId = await inTx(app, scope, (c) => insertEvent(c, scope));
    const close = await openTx(scope);
    try {
      await close.query(
        `UPDATE app.fiscal_periods SET status = 'hard_closed', soft_closed_at = now(), soft_closed_by = $2,
            hard_closed_at = now(), hard_closed_by = $2
          WHERE id = $1`,
        [openPeriodId, userId],
      );
      const posting = post(scope, [dr(a, '100.00'), cr(b, '100.00')], {
        date: '2026-08-20',
        eventId,
      });
      void posting.catch(() => undefined);
      await waitUntilBlocked('INSERT INTO app.journals');
      await close.query('COMMIT');
      await expect(posting).rejects.toMatchObject(check('journals_period_guard_check'));
    } finally {
      await close.query('ROLLBACK');
      close.release();
    }
  });

  it('refuses a journal naming a period that a closer locks after its audit chain lock, without a deadlock', async () => {
    const { scope, openPeriodId, userId } = await closedPeriod('live');
    const a = await insertAccount(scope);
    const b = await insertAccount(scope);
    const eventId = await inTx(app, scope, (c) => insertEvent(c, scope));
    // As withTx: the closer takes the tenant's audit chain lock first, then the period row FOR UPDATE.
    const close = await openTx(scope);
    try {
      await close.query(AUDIT_LOCK, [scope.tenantId]);
      const posting = post(scope, [dr(a, '100.00'), cr(b, '100.00')], {
        date: '2026-08-20',
        eventId,
        fiscalPeriodId: openPeriodId,
      });
      void posting.catch(() => undefined);
      await waitUntilBlocked('INSERT INTO app.journals');
      await close.query('SELECT id FROM app.fiscal_periods WHERE id = $1 FOR UPDATE', [
        openPeriodId,
      ]);
      await close.query(
        `UPDATE app.fiscal_periods SET status = 'hard_closed', soft_closed_at = now(), soft_closed_by = $2,
            hard_closed_at = now(), hard_closed_by = $2
          WHERE id = $1`,
        [openPeriodId, userId],
      );
      await close.query('COMMIT');
      await expect(posting).rejects.toMatchObject(check('journals_period_guard_check'));
    } finally {
      await close.query('ROLLBACK');
      close.release();
    }
  });

  it('refuses a duplicate posting of an event as a uniqueness error, without a deadlock', async () => {
    const { scope, a, b } = await twoAccounts();
    const header = { date: DATE, generation: 1 };
    const eventId = await inTx(app, scope, (c) => insertEvent(c, scope));
    // The first writer already holds the audit chain lock from an earlier audited write.
    const first = await openTx(scope);
    try {
      await first.query(AUDIT_LOCK, [scope.tenantId]);
      const second = post(scope, [dr(a, '100.00'), cr(b, '100.00')], { eventId });
      void second.catch(() => undefined);
      await waitUntilBlocked('INSERT INTO app.journals');
      const journal = await insertJournal(first, scope, { eventId });
      await insertLine(first, scope, journal, 1, dr(a, '100.00'), header);
      await insertLine(first, scope, journal, 2, cr(b, '100.00'), header);
      await first.query('COMMIT');
      await expect(second).rejects.toMatchObject(
        dup('journals_tenant_org_event_generation_revision_unique'),
      );
    } finally {
      await first.query('ROLLBACK');
      first.release();
    }
  });

  it("accepts a line inserted after a savepoint in the journal's transaction", async () => {
    const { scope, a, b } = await twoAccounts();
    const header = { date: DATE, generation: 1 };
    await expect(
      inTx(app, scope, async (c) => {
        const journal = await insertJournal(c, scope);
        await c.query('SAVEPOINT lines');
        await insertLine(c, scope, journal, 1, dr(a, '100.00'), header);
        await insertLine(c, scope, journal, 2, cr(b, '100.00'), header);
        await c.query('RELEASE SAVEPOINT lines');
        return journal;
      }),
    ).resolves.toEqual(expect.any(String));
  });

  it("refuses a journal whose source differs from its posting event's", async () => {
    const scope = await newScope();
    // The event is ('tax_invoice', its own source_id): a different id, or the same id under another type, is refused.
    for (const [sourceType, sameId] of [
      ['tax_invoice', false],
      ['payment', true],
    ] as const) {
      await expect(
        inTx(app, scope, async (c) => {
          const eventId = await insertEvent(c, scope);
          await c.query(
            `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, accounting_date,
                document_date, journal_type, source_type, source_id, total_npr)
              SELECT $1, $2, 1, $3, $4, $4, 'system', $5, CASE WHEN $6 THEN e.source_id ELSE $7 END, '100.00'
                FROM app.posting_events e WHERE e.id = $3`,
            [scope.tenantId, scope.organizationId, eventId, DATE, sourceType, sameId, randomUUID()],
          );
        }),
        `${sourceType}, same id ${String(sameId)}`,
      ).rejects.toMatchObject(check('journals_source_match_check'));
    }
  });
});
