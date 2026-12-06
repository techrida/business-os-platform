// Unit tests for the monthly audit seal job and its schedule (no database, no Valkey).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/seal.processor.test.ts
// The SQL side (audit.seal) is tested on a real Postgres in
// packages/db/src/audit.test.ts.
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { type Job, type Queue } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SystemDb } from '../db/system-db';
import { FAKE_SCOPE_A, FAKE_SCOPE_B, fakeTenantRunner } from '../db/test/fake-tenant-runner';
import { AUDIT_SEAL_JOB, SealProcessor, SealScheduler, previousUtcMonth } from './seal.processor';

const job = (name: string): Job => ({ name }) as Job;

/** A SYSTEM_DB whose tenant list is `ids`. */
function systemDbOf(ids: readonly string[]) {
  return {
    select: () => ({ from: () => Promise.resolve(ids.map((id) => ({ id }))) }),
  } as unknown as SystemDb;
}

const BOTH = systemDbOf([FAKE_SCOPE_A.tenantId, FAKE_SCOPE_B.tenantId]);

/** A runner over tenants A and B whose transaction answers audit.seal with `execute`. */
function sealRunner(execute: ReturnType<typeof vi.fn>) {
  return fakeTenantRunner({ scopes: [FAKE_SCOPE_A, FAKE_SCOPE_B], tx: { execute } });
}

describe('previousUtcMonth', () => {
  it('counts UTC months, including across a year', () => {
    expect(previousUtcMonth(new Date('2026-11-08T10:00:00Z'))).toBe('2026-10-01');
    expect(previousUtcMonth(new Date('2026-01-01T00:00:00Z'))).toBe('2025-12-01');
    // 02:00 Kathmandu on 1 Nov is still 31 Oct in UTC, so the previous UTC month is September.
    expect(previousUtcMonth(new Date('2026-10-31T20:15:00Z'))).toBe('2026-09-01');
  });
});

describe('SealProcessor', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('E1 seals every tenant in its own transaction with a two-minute timeout', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ sealed: true, last_seq: '1' }] });
    const { runner, runs, jobs } = sealRunner(execute);

    const result = await new SealProcessor(runner, BOTH).process(job(AUDIT_SEAL_JOB));

    expect(result).toEqual({
      month: previousUtcMonth(new Date()),
      tenants: 2,
      sealed: 2,
      alreadySealed: 0,
    });
    expect(runs.map((r) => r.scope)).toEqual([FAKE_SCOPE_A, FAKE_SCOPE_B]);
    expect(runs.map((r) => r.options)).toEqual([
      { statementTimeoutMs: 120_000 },
      { statementTimeoutMs: 120_000 },
    ]);
    expect(jobs).toEqual(['audit-seal']);
    const dialect = new PgDialect();
    const params = execute.mock.calls.map(([query]) => dialect.sqlToQuery(query as SQL).params);
    expect(params).toEqual([
      [FAKE_SCOPE_A.tenantId, previousUtcMonth(new Date())],
      [FAKE_SCOPE_B.tenantId, previousUtcMonth(new Date())],
    ]);
  });

  it('E2 a tenant with nothing to seal counts as already sealed', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ sealed: false, last_seq: null }] });
    const { runner } = sealRunner(execute);

    const result = await new SealProcessor(runner, BOTH).process(job(AUDIT_SEAL_JOB));

    expect(result).toMatchObject({ sealed: 0, alreadySealed: 2 });
  });

  it('E3 one tenant failing does not stop the others and fails the job', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('chain broken'))
      .mockResolvedValue({ rows: [{ sealed: true, last_seq: '1' }] });
    const { runner } = sealRunner(execute);

    await expect(new SealProcessor(runner, BOTH).process(job(AUDIT_SEAL_JOB))).rejects.toThrow(
      /^audit seal \d{4}-\d{2}-01: 1 of 2 tenant\(s\) failed: 00000000-0000-4000-8000-00000000000a: chain broken$/,
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('E5 a tenant forEachTenant cannot visit (no default entity) fails the job; the others still seal', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ sealed: true, last_seq: '1' }] });
    const { runner } = sealRunner(execute);
    const orphan = '00000000-0000-4000-8000-00000000000c';
    const all = systemDbOf([FAKE_SCOPE_A.tenantId, FAKE_SCOPE_B.tenantId, orphan]);

    await expect(new SealProcessor(runner, all).process(job(AUDIT_SEAL_JOB))).rejects.toThrow(
      /^audit seal \d{4}-\d{2}-01: 1 of 3 tenant\(s\) failed: 00000000-0000-4000-8000-00000000000c: tenant has no default entity$/,
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('E4 an unknown job name fails', async () => {
    const { runner } = sealRunner(vi.fn());
    await expect(new SealProcessor(runner, BOTH).process(job('audit.other'))).rejects.toThrow(
      'Unknown audit job: audit.other',
    );
  });
});

describe('SealScheduler', () => {
  it('upserts one monthly seal at 02:00 Kathmandu on the 1st', async () => {
    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    await new SealScheduler({ upsertJobScheduler } as unknown as Queue).onModuleInit();

    expect(upsertJobScheduler).toHaveBeenCalledTimes(1);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'audit.seal.monthly',
      { pattern: '0 6 1 * *', tz: 'Asia/Kathmandu' },
      expect.objectContaining({ name: 'audit.seal' }),
    );
  });
});
