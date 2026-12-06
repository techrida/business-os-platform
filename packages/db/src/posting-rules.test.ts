// Integration tests for 0545_posting_rules (P7 unit F06) on a real, empty postgres started by Testcontainers (needs
// Docker). Run with: pnpm --filter @bos/db exec vitest run src/posting-rules.test.ts
//
// What the posting rule tables must hold:
//   * one draft or pending rule set per entity, one active set per effective date, a unique set number, and an
//     active set always has an effective date;
//   * a set's rules are frozen once the set leaves draft;
//   * one open posting exception per event and generation; an ignored exception has a reason, a closed one a date;
//   * a journal names a rule set that exists.
//
// Writes run as bos_app with the tenant and acting entity set per transaction like withTx; "owner" cases use the
// bos_owner pool with the same settings.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const check = (constraint: string) => ({ code: '23514', constraint });
const fk = (constraint: string) => ({ code: '23503', constraint });
const dup = (constraint: string) => ({ code: '23505', constraint });

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface Fixture {
  scope: Scope;
  userId: string;
}

async function setScope(c: PoolClient, scope: Scope): Promise<void> {
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:posting-rules-test'],
    ['bos.correlation_id', `posting-rules-test:${randomUUID()}`],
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

async function newFixture(): Promise<Fixture> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  return { scope: { tenantId, organizationId }, userId };
}

interface SetInput {
  version: number;
  status: string;
  effectiveFrom: string | null;
}

async function insertSet(pool: Pool, f: Fixture, input: Partial<SetInput> = {}): Promise<string> {
  const s: SetInput = { version: 1, status: 'draft', effectiveFrom: null, ...input };
  return inTx(pool, f.scope, async (c) =>
    firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.posting_rule_sets (tenant_id, organization_id, version, status, effective_from, created_by)
          VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [f.scope.tenantId, f.scope.organizationId, s.version, s.status, s.effectiveFrom, f.userId],
      ),
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:posting-rules-test'],
    ['bos.correlation_id', 'posting-rules-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('rule set keys and states', () => {
  it('rule sets: one draft or pending set, one active set per date, version unique', async () => {
    const f = await newFixture();
    await insertSet(owner, f, { version: 1 });
    await expect(insertSet(owner, f, { version: 2 })).rejects.toMatchObject(
      dup('posting_rule_sets_tenant_org_draft_unique'),
    );
    await expect(
      insertSet(owner, f, { version: 2, status: 'pending_approval', effectiveFrom: '2026-07-17' }),
    ).rejects.toMatchObject(dup('posting_rule_sets_tenant_org_draft_unique'));

    await insertSet(owner, f, { version: 3, status: 'active', effectiveFrom: '2026-07-17' });
    await expect(
      insertSet(owner, f, { version: 4, status: 'active', effectiveFrom: '2026-07-17' }),
    ).rejects.toMatchObject(dup('posting_rule_sets_tenant_org_active_from_unique'));
    await insertSet(owner, f, { version: 4, status: 'active', effectiveFrom: '2026-08-17' });
    await insertSet(owner, f, { version: 5, status: 'retired', effectiveFrom: '2026-07-17' });

    await expect(
      insertSet(owner, f, { version: 6, status: 'active', effectiveFrom: null }),
    ).rejects.toMatchObject(check('posting_rule_sets_effective_from_check'));
    await expect(
      insertSet(owner, f, { version: 3, status: 'retired', effectiveFrom: '2026-01-01' }),
    ).rejects.toMatchObject(dup('posting_rule_sets_tenant_org_version_unique'));
    await expect(
      insertSet(owner, f, { version: 0, status: 'retired', effectiveFrom: '2026-01-01' }),
    ).rejects.toMatchObject(check('posting_rule_sets_version_check'));
  });
});

async function insertRule(
  c: PoolClient,
  scope: Scope,
  ruleSetId: string,
  lineNo = 1,
): Promise<string> {
  return firstId(
    await c.query<{ id: string }>(
      `INSERT INTO app.posting_rules (tenant_id, organization_id, rule_set_id, event_type, component_key, line_no,
          side, account_source, role_key)
        VALUES ($1, $2, $3, 'finance.vendor_credit_note.posted', 'expense', $4, 'debit', 'role', 'ar_control')
        RETURNING id`,
      [scope.tenantId, scope.organizationId, ruleSetId, lineNo],
    ),
  );
}

async function setStatus(f: Fixture, setId: string, status: string): Promise<void> {
  await inTx(owner, f.scope, (c) =>
    c.query(
      `UPDATE app.posting_rule_sets SET status = $2, effective_from = coalesce(effective_from, '2026-07-17')
        WHERE id = $1`,
      [setId, status],
    ),
  );
}

describe('rules freeze once the set leaves draft', () => {
  it('posting_rules_frozen refuses insert, update and delete once the set is not draft', async () => {
    const f = await newFixture();
    const setId = await insertSet(owner, f);
    const ruleId = await inTx(app, f.scope, (c) => insertRule(c, f.scope, setId));
    await setStatus(f, setId, 'pending_approval');

    const frozen = {
      code: '23514',
      message: expect.stringMatching(/^posting rules of rule set /) as unknown,
    };
    await expect(inTx(app, f.scope, (c) => insertRule(c, f.scope, setId, 2))).rejects.toMatchObject(
      frozen,
    );
    await expect(
      inTx(app, f.scope, (c) =>
        c.query(`UPDATE app.posting_rules SET line_no = 3 WHERE id = $1`, [ruleId]),
      ),
    ).rejects.toMatchObject(frozen);
    await expect(
      inTx(app, f.scope, (c) => c.query(`DELETE FROM app.posting_rules WHERE id = $1`, [ruleId])),
    ).rejects.toMatchObject(frozen);

    await setStatus(f, setId, 'draft');
    await inTx(app, f.scope, (c) => insertRule(c, f.scope, setId, 2));
    const { rows } = await inTx(app, f.scope, (c) =>
      c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.posting_rules WHERE rule_set_id = $1`,
        [setId],
      ),
    );
    expect(rows[0]?.n).toBe(2);
  });
});

async function insertEvent(c: PoolClient, scope: Scope): Promise<string> {
  return firstId(
    await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event)
        VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued') RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID()],
    ),
  );
}

interface ExceptionInput {
  status: string;
  reason: string | null;
  resolvedAt: string | null;
}

async function insertException(
  f: Fixture,
  eventId: string,
  input: Partial<ExceptionInput> = {},
): Promise<string> {
  const x: ExceptionInput = { status: 'open', reason: null, resolvedAt: null, ...input };
  return inTx(app, f.scope, async (c) =>
    firstId(
      await c.query<{ id: string }>(
        `INSERT INTO app.posting_exceptions (tenant_id, organization_id, posting_event_id, generation, code, status,
            reason, resolved_at)
          VALUES ($1, $2, $3, 1, 'NO_RULE', $4, $5, $6) RETURNING id`,
        [f.scope.tenantId, f.scope.organizationId, eventId, x.status, x.reason, x.resolvedAt],
      ),
    ),
  );
}

describe('one open exception per event and generation', () => {
  it('one open exception per event and generation; ignored needs a reason; resolved needs resolved_at', async () => {
    const f = await newFixture();
    const eventId = await inTx(app, f.scope, (c) => insertEvent(c, f.scope));
    const first = await insertException(f, eventId);
    await expect(insertException(f, eventId)).rejects.toMatchObject(
      dup('posting_exceptions_tenant_org_event_generation_open_unique'),
    );

    await inTx(app, f.scope, (c) =>
      c.query(
        `UPDATE app.posting_exceptions SET status = 'resolved', resolved_at = now() WHERE id = $1`,
        [first],
      ),
    );
    await insertException(f, eventId);

    await expect(
      insertException(f, eventId, {
        status: 'ignored_with_reason',
        reason: '   ',
        resolvedAt: '2026-11-09T00:00:00Z',
      }),
    ).rejects.toMatchObject(check('posting_exceptions_reason_check'));
    await expect(insertException(f, eventId, { status: 'resolved' })).rejects.toMatchObject(
      check('posting_exceptions_resolved_check'),
    );
    await insertException(f, eventId, {
      status: 'ignored_with_reason',
      reason: 'Nothing to post',
      resolvedAt: '2026-11-09T00:00:00Z',
    });
  });
});

describe('journals name a real rule set', () => {
  it('journals_rule_set_fk refuses an unknown rule set', async () => {
    const f = await newFixture();
    const accounts = await inTx(owner, f.scope, async (c) => {
      const ids: string[] = [];
      for (const code of ['1000', '2000']) {
        ids.push(
          firstId(
            await c.query<{ id: string }>(
              `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
                VALUES ($1, $2, $3, 'Test account', 'asset', 'debit', '2000-01-01') RETURNING id`,
              [f.scope.tenantId, f.scope.organizationId, code],
            ),
          ),
        );
      }
      return ids;
    });
    await expect(
      inTx(owner, f.scope, async (c) => {
        const eventId = await insertEvent(c, f.scope);
        const event = await c.query<{ source_id: string }>(
          `SELECT source_id FROM app.posting_events WHERE id = $1`,
          [eventId],
        );
        const journalId = firstId(
          await c.query<{ id: string }>(
            `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, accounting_date,
                document_date, journal_type, rule_set_id, source_type, source_id, total_npr)
              VALUES ($1, $2, 1, $3, '2026-11-09', '2026-11-09', 'system', $4, 'tax_invoice', $5, '100.00')
              RETURNING id`,
            [
              f.scope.tenantId,
              f.scope.organizationId,
              eventId,
              randomUUID(),
              event.rows[0]?.source_id,
            ],
          ),
        );
        for (const [i, [accountId, debit, credit]] of [
          [accounts[0], '100.00', '0'],
          [accounts[1], '0', '100.00'],
        ].entries()) {
          await c.query(
            `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr,
                credit_npr, currency, amount, fx_rate, accounting_date, generation)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', 100, 1, '2026-11-09', 1)`,
            [f.scope.tenantId, f.scope.organizationId, journalId, i + 1, accountId, debit, credit],
          );
        }
      }),
    ).rejects.toMatchObject(fk('journals_rule_set_fk'));
  });
});
