// Unit tests for AuditService against a fake Db (no database, no Docker).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.service.fake.test.ts
//
// audit.service.test.ts covers the SQL for real. This file pins what a real database cannot be made to
// produce on demand: a broken chain with a `reason` from audit.verify_chain.
import { AuditEventDtoSchema } from '@bos/contracts';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import {
  AuditNewestFirstTooLargeError,
  AuditService,
  AuditVerifyTooSlowError,
  decodeAuditCursor,
  encodeAuditCursor,
  NEWEST_FIRST_MAX_PAGES,
} from './audit.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const dialect = new PgDialect();

/**
 * A transaction() for a fake Db: list reads inside withTx (R-07), whose first statement sets the bos.* settings. That
 * statement is answered here, so `execute` sees only the reads, as it did on the plain pool.
 */
function txOf(execute: (query: SQL) => unknown) {
  const isTxSettings = (query: SQL) =>
    dialect.sqlToQuery(query).sql.includes("set_config('bos.actor_id'");
  const tx = {
    execute: (query: SQL) => (isTxSettings(query) ? Promise.resolve({ rows: [] }) : execute(query)),
  };
  return vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx));
}

/**
 * A Db whose execute() answers with `rows` and remembers the SQL text it was given. Its transaction() hands the
 * same execute to the callback, so a read inside a transaction is seen too.
 */
function fakeDb(rows: unknown[]) {
  const execute = vi.fn().mockResolvedValue({ rows });
  return {
    db: {
      execute,
      transaction: txOf(execute),
    } as unknown as Db,
    execute,
    sqlOf: () => dialect.sqlToQuery((execute.mock.calls[0] as [SQL])[0]),
    lastSqlOf: () => dialect.sqlToQuery((execute.mock.calls.at(-1) as [SQL])[0]),
  };
}

describe('AuditService.verifyChain reason', () => {
  it.each(['hash_mismatch', 'prev_hash_mismatch', 'seal_count_mismatch', 'seal_hash_mismatch'])(
    'carries %s through from verify_chain',
    async (reason) => {
      const { db } = fakeDb([{ ok: false, rows: '7', first_bad_seq: '3', reason }]);
      await expect(new AuditService(db).verifyChain(TENANT, '2026-11')).resolves.toEqual({
        tenantId: TENANT,
        month: '2026-11',
        ok: false,
        rows: 7,
        firstBadSeq: 3,
        reason,
      });
    },
  );

  it('answers reason null when verify_chain gives none', async () => {
    const { db } = fakeDb([{ ok: true, rows: '2', first_bad_seq: null, reason: null }]);
    const result = await new AuditService(db).verifyChain(TENANT, '2026-11');
    expect(result).toMatchObject({ ok: true, firstBadSeq: null, reason: null });
  });

  it('still works when verify_chain has no reason column yet', async () => {
    const { db } = fakeDb([{ ok: true, rows: '2', first_bad_seq: null }]);
    const result = await new AuditService(db).verifyChain(TENANT, '2026-11');
    expect(result.reason).toBeNull();
  });

  it('reads reason without naming the column, so it also runs before verify_chain has it', async () => {
    const { db, lastSqlOf } = fakeDb([{ ok: true, rows: '0', first_bad_seq: null, reason: null }]);
    await new AuditService(db).verifyChain(TENANT, '2026-11');
    expect(lastSqlOf().sql).toContain(`to_jsonb(v)->>'reason'`);
  });
});

describe('AuditService.verifyChain limit', () => {
  it('verifyChain sets its own 30-second limit in the same transaction before checking', async () => {
    const { db, execute } = fakeDb([{ ok: true, rows: '0', first_bad_seq: null, reason: null }]);
    await new AuditService(db).verifyChain(TENANT, '2026-11');
    expect(db.transaction).toHaveBeenCalledTimes(1);
    const statements = execute.mock.calls.map((c) => dialect.sqlToQuery(c[0] as SQL));
    expect(statements[0]?.sql).toContain(`set_config('statement_timeout'`);
    expect(statements[0]?.params).toContain(30000);
    expect(statements.at(-1)?.sql).toContain('audit.verify_chain');
  });

  it("verifyChain never raises the session's own statement limit", async () => {
    const { db, execute } = fakeDb([{ ok: true, rows: '0', first_bad_seq: null, reason: null }]);
    await new AuditService(db).verifyChain(TENANT, '2026-11');
    const first = dialect.sqlToQuery(execute.mock.calls[0]?.[0] as SQL).sql;
    expect(first).toMatch(
      /least\(.*nullif\(\(SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout'\), 0\)\)/,
    );
  });

  it('verifyChain turns a statement timeout into AuditVerifyTooSlowError', async () => {
    const timeout = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });
    const slow = fakeDb([]);
    slow.execute.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(timeout);
    const error: unknown = await new AuditService(slow.db)
      .verifyChain(TENANT, '2026-11')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuditVerifyTooSlowError);
    expect((error as Error).message).toMatch(/^Checking 2026-11 took longer than 30 seconds/);

    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const other = fakeDb([]);
    other.execute.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(deadlock);
    await expect(new AuditService(other.db).verifyChain(TENANT, '2026-11')).rejects.toBe(deadlock);
  });
});

describe('AuditService.list canonical text', () => {
  const row = {
    id: '1',
    tenant_id: TENANT,
    organization_id: TENANT,
    chain_month: '2026-11-01',
    seq: '1',
    occurred_at: '2026-11-08T10:00:00.000001Z',
    actor_kind: 'system',
    actor_id: 'system:test',
    action: 'x.y',
    entity_type: 'x',
    entity_id: '1',
    before: null,
    after: { a: 1.5 },
    meta: null,
    before_text: null,
    after_text: '{"a": 1.50}',
    meta_text: null,
    ip: null,
    user_agent: null,
    correlation_id: 'c',
    prev_hash: Buffer.from('00', 'hex'),
    hash: Buffer.from('ab', 'hex'),
  };

  it('selects the jsonb columns as ::text and passes the text through untouched', async () => {
    const { db, sqlOf } = fakeDb([row]);
    const [event] = await new AuditService(db).list(
      { tenantId: TENANT, organizationId: TENANT },
      { limit: 10 },
    );
    const text = sqlOf().sql;
    expect(text).toMatch(/before::text AS before_text/);
    expect(text).toMatch(/after::text AS after_text/);
    expect(text).toMatch(/meta::text AS meta_text/);
    expect(event?.canonical).toEqual({ before: null, after: '{"a": 1.50}', meta: null });
    expect(event?.after).toEqual({ a: 1.5 });
  });
});

describe('AuditService.list actor names', () => {
  const ACCOUNTANT = '22222222-2222-4222-8222-222222222222';
  const FINANCE = '33333333-3333-4333-8333-333333333333';
  const OTHER_TENANT_USER = '44444444-4444-4444-8444-444444444444';
  const scope = { tenantId: TENANT, organizationId: TENANT };

  const base = {
    tenant_id: TENANT,
    organization_id: TENANT,
    chain_month: '2026-11-01',
    occurred_at: '2026-11-08T10:00:00.000001Z',
    action: 'approval.approved',
    entity_type: 'approval_request',
    entity_id: 'r1',
    before: null,
    after: null,
    meta: null,
    before_text: null,
    after_text: null,
    meta_text: null,
    ip: null,
    user_agent: null,
    correlation_id: 'c',
    prev_hash: Buffer.from('00', 'hex'),
    hash: Buffer.from('ab', 'hex'),
  };
  const event = (id: string, kind: string, actorId: string) => ({
    ...base,
    id,
    seq: id,
    actor_kind: kind,
    actor_id: actorId,
  });

  /** Answers the events query first, then the users query, and keeps both statements. */
  function twoStepDb(events: unknown[], users: unknown[]) {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: events })
      .mockResolvedValueOnce({ rows: users });
    const sqls = () => execute.mock.calls.map((c) => dialect.sqlToQuery(c[0] as SQL));
    return { db: { execute, transaction: txOf(execute) } as unknown as Db, execute, sqls };
  }

  it('adds the display name of a seeded person, one batched tenant-scoped query for the whole page', async () => {
    const { db, execute, sqls } = twoStepDb(
      [
        event('1', 'user', ACCOUNTANT),
        event('2', 'user', ACCOUNTANT),
        event('3', 'user', FINANCE),
        event('4', 'system', 'system:seal'),
      ],
      [
        { id: ACCOUNTANT, display_name: 'Dev Accountant' },
        { id: FINANCE, display_name: 'Dev Finance' },
      ],
    );
    const events = await new AuditService(db).list(scope, { limit: 10 });

    expect(execute).toHaveBeenCalledTimes(2);
    const users = sqls()[1];
    expect(users?.sql).toMatch(/FROM app\.users/);
    expect(users?.sql).toMatch(/tenant_id = \$1::uuid/);
    expect(users?.sql).not.toMatch(/email/);
    // The tenant comes from the caller's scope; the ids are deduplicated and the system actor is not looked up.
    expect(users?.params).toEqual([TENANT, ACCOUNTANT, FINANCE]);
    expect(events.map((e) => e.actorDisplayName)).toEqual([
      'Dev Accountant',
      'Dev Accountant',
      'Dev Finance',
      null,
    ]);
    // The consumer's schema (listAudit in the workspace) must not strip the name.
    expect(AuditEventDtoSchema.parse(events[0])).toMatchObject({
      actorDisplayName: 'Dev Accountant',
    });
  });

  it('gives null for an unknown id, another tenant, a blank name and non-user actors', async () => {
    const { db } = twoStepDb(
      [
        event('1', 'user', OTHER_TENANT_USER),
        event('2', 'user', ACCOUNTANT),
        event('3', 'user', 'not-a-uuid'),
        event('4', 'seed', 'seed'),
        event('5', 'zitadel', FINANCE),
      ],
      // The tenant filter keeps OTHER_TENANT_USER out of the rows; FINANCE is a zitadel actor, never asked for.
      [{ id: ACCOUNTANT, display_name: '   ' }],
    );
    const events = await new AuditService(db).list(scope, { limit: 10 });
    expect(events.map((e) => e.actorDisplayName)).toEqual([null, null, null, null, null]);
    expect(events.map((e) => e.actorId)).toEqual([
      OTHER_TENANT_USER,
      ACCOUNTANT,
      'not-a-uuid',
      'seed',
      FINANCE,
    ]);
    for (const e of events) expect(AuditEventDtoSchema.parse(e).actorDisplayName).toBeNull();
  });

  it('does not query users when no event was made by a person, and leaves the hashed fields alone', async () => {
    const { db, execute } = twoStepDb([event('1', 'system', 'system:seal')], []);
    const [e] = await new AuditService(db).list(scope, { limit: 10 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(e).toMatchObject({ actorId: 'system:seal', hash: 'ab', prevHash: '00' });
  });
});

describe('AuditService.list order=desc', () => {
  const scope = { tenantId: TENANT, organizationId: TENANT };
  const fullRow = (id: number) => ({
    id: String(id),
    tenant_id: TENANT,
    organization_id: TENANT,
    chain_month: '2026-11-01',
    seq: String(id),
    occurred_at: '2026-11-08T10:00:00.000001Z',
    actor_kind: 'system',
    actor_id: 'system:test',
    action: 'x.y',
    entity_type: 'x',
    entity_id: String(id),
    before: null,
    after: null,
    meta: null,
    before_text: null,
    after_text: null,
    meta_text: null,
    ip: null,
    user_agent: null,
    correlation_id: 'c',
    prev_hash: Buffer.from('00', 'hex'),
    hash: Buffer.from('ab', 'hex'),
  });

  /**
   * Behaves like audit.read_events over events 1..total: ascending ids after the cursor, at most `lim`.
   * The cursor and limit are the 7th and 8th parameters, as the service passes them.
   */
  function readEventsDb(total: number) {
    const execute = vi.fn((query: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(query);
      const after = params[6] === null ? 0 : Number(params[6]);
      const lim = Number(params[7]);
      const ids: number[] = [];
      for (let id = after + 1; id <= total && ids.length < lim; id += 1) ids.push(id);
      const idOnly = !text.includes('to_char');
      return Promise.resolve({
        rows: ids.map((id) => (idOnly ? { id: String(id) } : fullRow(id))),
      });
    });
    return { db: { execute, transaction: txOf(execute) } as unknown as Db, execute };
  }

  it('returns the newest events, newest first, past several 500-row pages', async () => {
    const { db, execute } = readEventsDb(1234);
    const events = await new AuditService(db).list(scope, { limit: 50, order: 'desc' });

    expect(events.map((e) => e.id)).toEqual(Array.from({ length: 50 }, (_, i) => String(1234 - i)));
    // Three id-only pages (500, 500, 234), then one full read of the tail.
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('returns every event, newest first, when fewer than the limit match', async () => {
    const { db } = readEventsDb(3);
    const events = await new AuditService(db).list(scope, { limit: 50, order: 'desc' });
    expect(events.map((e) => e.id)).toEqual(['3', '2', '1']);
  });

  it('returns the oldest events, oldest first, when the order is left out', async () => {
    const { db } = readEventsDb(1234);
    const events = await new AuditService(db).list(scope, { limit: 50 });
    expect(events.map((e) => e.id)).toEqual(Array.from({ length: 50 }, (_, i) => String(i + 1)));
  });

  it('refuses instead of returning a truncated tail when too many events match', async () => {
    const { db, execute } = readEventsDb(NEWEST_FIRST_MAX_PAGES * 500 + 1);
    await expect(
      new AuditService(db).list(scope, { limit: 50, order: 'desc' }),
    ).rejects.toBeInstanceOf(AuditNewestFirstTooLargeError);
    expect(execute).toHaveBeenCalledTimes(NEWEST_FIRST_MAX_PAGES);
  });
});

describe('AuditService.listWithApprovalTypes (P7, H01; R-13)', () => {
  const R1 = '55555555-5555-4555-8555-555555555555';
  const scope = { tenantId: TENANT, organizationId: TENANT };
  const row = {
    id: '1',
    tenant_id: TENANT,
    organization_id: TENANT,
    chain_month: '2026-11-01',
    seq: '1',
    occurred_at: '2026-11-08T10:00:00.000001Z',
    actor_kind: 'system',
    actor_id: 'system:test',
    action: 'x.y',
    entity_type: 'approval_steps',
    entity_id: '1',
    before: null,
    after: { request_id: R1 },
    meta: null,
    before_text: null,
    after_text: `{"request_id": "${R1}"}`,
    meta_text: null,
    ip: null,
    user_agent: null,
    correlation_id: 'c',
    prev_hash: Buffer.from('00', 'hex'),
    hash: Buffer.from('ab', 'hex'),
  };

  /** A Db whose transaction hands out `tx`; the pool's own execute must not be used. */
  function fakeTxDb(rows: unknown[]) {
    const tx = {
      execute: vi.fn().mockResolvedValue({ rows }),
      select: vi.fn(() => ({
        from: () => ({ where: () => Promise.resolve([{ id: R1, documentType: 'quotation' }]) }),
      })),
    };
    const db = {
      execute: vi.fn(),
      transaction: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    return { tx, db };
  }

  it('reads the page and its approval types on the same read-only transaction', async () => {
    const { tx, db } = fakeTxDb([row]);
    const result = await new AuditService(db as unknown as Db).listWithApprovalTypes(scope, {
      limit: 10,
    });
    expect(result.items.map((e) => e.entityType)).toEqual(['approval_steps']);
    expect(result.approvalTypes).toEqual(new Map([[R1, 'quotation']]));
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.execute).not.toHaveBeenCalled();
    // The withTx settings statement, then the page read; the approval lookup on the same handle.
    expect(tx.execute).toHaveBeenCalledTimes(2);
    expect(tx.select).toHaveBeenCalledTimes(1);
  });

  it('runs no approval query for a page without approval-linked rows', async () => {
    const { tx, db } = fakeTxDb([{ ...row, entity_type: 'memo' }]);
    const result = await new AuditService(db as unknown as Db).listWithApprovalTypes(scope, {
      limit: 10,
    });
    expect(result.approvalTypes.size).toBe(0);
    expect(tx.select).not.toHaveBeenCalled();
    expect(db.transaction).toHaveBeenCalledTimes(1);
  });
});

describe('audit cursor: every bigint id, nothing above', () => {
  it('round-trips the largest bigint and refuses one above it', () => {
    expect(decodeAuditCursor(encodeAuditCursor('9223372036854775807'))).toBe('9223372036854775807');
    expect(decodeAuditCursor(encodeAuditCursor('1000000000000000000'))).toBe('1000000000000000000');
    expect(decodeAuditCursor(encodeAuditCursor('9223372036854775808'))).toBeNull();
    expect(decodeAuditCursor(encodeAuditCursor('10000000000000000000'))).toBeNull();
  });
});
