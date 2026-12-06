// Integration test of the retention runner on a real Postgres (P7 unit H05, tests N1 to N9): one run row per data
// class and day, "Retention not set" for an empty period, the cut-off handed to the class's handlers, a day that runs
// once, one audit event per run row, a failing handler that leaves the day to run again, and the status reads.
// Real: migrations, bos_app queries (no-RLS test role), SettingsService, AuditService, TenantRunner. Faked: the
// handlers (FakeHandler).
// Run: pnpm --filter @bos/api exec vitest run src/modules/people-retention/retention.integration.test.ts
import 'reflect-metadata';

import {
  RETENTION_DATA_CLASSES,
  RetentionStatusDtoSchema,
  type RetentionDataClass,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db } from '../../platform/db/db.module';
import { TenantRunner } from '../../platform/db/tenant-run';
import { systemActor, type DbTransaction, type TxScope } from '../../platform/db/tx';
import type { RetentionHandler } from './retention.ports';
import { RetentionService } from './retention.service';
import { FakeHandler, setRetention } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const RUN_DATE = '2026-12-05';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let runner: TenantRunner;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  runner = new TenantRunner(db);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

interface World {
  scope: TxScope;
  userId: string;
  service: RetentionService;
}

/** A fresh tenant and entity, a login to save settings with, and a new RetentionService. */
async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId });
  return { scope, userId, service: new RetentionService(new AuditService(db)) };
}

const inTx = <T>(w: World, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  runner.runInTenant(w.scope, systemActor('people.retention'), async (tx) => await fn(tx));

const run = (w: World, day = RUN_DATE): Promise<void> =>
  inTx(w, (tx) => w.service.runFor(tx, w.scope, day));

interface RunRow {
  data_class: RetentionDataClass;
  retention_months: number | null;
  cut_off: string | null;
  outcome: string;
  purged_count: number;
  detail: Record<string, number>;
}

async function runRows(w: World, day = RUN_DATE): Promise<RunRow[]> {
  const { rows } = await ownerPool.query<RunRow>(
    `SELECT data_class, retention_months, to_char(cut_off, 'YYYY-MM-DD') AS cut_off, outcome, purged_count, detail
       FROM app.retention_runs
      WHERE tenant_id = $1 AND organization_id = $2 AND run_date = $3
      ORDER BY data_class`,
    [w.scope.tenantId, w.scope.organizationId, day],
  );
  return rows;
}

async function jobRunCount(w: World, day = RUN_DATE): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM ops.people_job_runs
      WHERE tenant_id = $1 AND organization_id = $2 AND job = 'people.retention' AND run_date = $3`,
    [w.scope.tenantId, w.scope.organizationId, day],
  );
  return Number(rows[0]?.n ?? 0);
}

const rowOf = (rows: RunRow[], dataClass: RetentionDataClass): RunRow | undefined =>
  rows.find((r) => r.data_class === dataClass);

describe('the retention run with every period empty', () => {
  it('N1 with every period empty a run writes six not_set rows and purges nothing', async () => {
    const w = await newWorld();
    const handler = new FakeHandler('fake.photo', 'checkin_photo', 3);
    w.service.registerHandler(handler);
    await run(w);
    const rows = await runRows(w);
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.data_class).sort()).toEqual([...RETENTION_DATA_CLASSES].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ outcome: 'not_set', retention_months: null, cut_off: null });
    }
    expect(handler.calls).toEqual([]);
  });

  it('N2 isSet and stateOf read the setting', async () => {
    const w = await newWorld();
    for (const dataClass of RETENTION_DATA_CLASSES) {
      expect(await inTx(w, (tx) => w.service.isSet(tx, w.scope, dataClass)), dataClass).toBe(false);
    }
    await setRetention(db, w.scope, w.userId, 'checkin_photo', 6);
    expect(await inTx(w, (tx) => w.service.stateOf(tx, w.scope, 'checkin_photo'))).toEqual({
      dataClass: 'checkin_photo',
      set: true,
      months: 6,
    });
    expect(await inTx(w, (tx) => w.service.isSet(tx, w.scope, 'checkin_photo'))).toBe(true);
  });
});

describe('the retention run with a period set', () => {
  it('N3 a set period calls its handlers with the cut-off and records the count', async () => {
    const w = await newWorld();
    const handler = new FakeHandler('fake.photo', 'checkin_photo', 3);
    w.service.registerHandler(handler);
    await setRetention(db, w.scope, w.userId, 'checkin_photo', 6);
    await run(w);
    expect(handler.calls).toEqual(['2026-06-05']);
    const rows = await runRows(w);
    expect(rowOf(rows, 'checkin_photo')).toMatchObject({
      outcome: 'purged',
      retention_months: 6,
      cut_off: '2026-06-05',
      purged_count: 3,
      detail: { 'fake.photo': 3 },
    });
    const others = rows.filter((r) => r.data_class !== 'checkin_photo');
    expect(others).toHaveLength(5);
    for (const r of others) expect(r.outcome).toBe('not_set');
  });

  it('N4 a second run on the same day changes nothing', async () => {
    const w = await newWorld();
    const handler = new FakeHandler('fake.photo', 'checkin_photo', 3);
    w.service.registerHandler(handler);
    await setRetention(db, w.scope, w.userId, 'checkin_photo', 6);
    await run(w);
    await run(w);
    expect(await runRows(w)).toHaveLength(6);
    expect(handler.calls).toHaveLength(1);
    expect(await jobRunCount(w)).toBe(1);
  });

  it('N5 a set period with nothing due writes nothing_due', async () => {
    const w = await newWorld();
    w.service.registerHandler(new FakeHandler('fake.punches', 'raw_punches', 0));
    await setRetention(db, w.scope, w.userId, 'raw_punches', 12);
    await run(w);
    expect(rowOf(await runRows(w), 'raw_punches')).toMatchObject({
      outcome: 'nothing_due',
      purged_count: 0,
      retention_months: 12,
      cut_off: '2025-12-05',
      detail: { 'fake.punches': 0 },
    });
  });
});

describe('the retention run audit and retry', () => {
  it('N6 writes one people.retention.run audit event per run row', async () => {
    const w = await newWorld();
    w.service.registerHandler(new FakeHandler('fake.photo', 'checkin_photo', 2));
    await setRetention(db, w.scope, w.userId, 'checkin_photo', 6);
    await run(w);
    const { rows } = await ownerPool.query<{ meta: { dataClass: string; outcome: string } }>(
      `SELECT meta FROM audit.audit_events
        WHERE action = 'people.retention.run' AND tenant_id = $1 AND organization_id = $2`,
      [w.scope.tenantId, w.scope.organizationId],
    );
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.meta.dataClass).sort()).toEqual([...RETENTION_DATA_CLASSES].sort());
    expect(rows.find((r) => r.meta.dataClass === 'checkin_photo')?.meta.outcome).toBe('purged');
  });

  it('N7 a failing handler leaves no run rows and the next run tries again', async () => {
    const w = await newWorld();
    const failing: RetentionHandler = {
      key: 'fake.failing',
      dataClass: 'leave_evidence',
      purge: () => Promise.reject(new Error('disk on fire')),
    };
    w.service.registerHandler(failing);
    await setRetention(db, w.scope, w.userId, 'leave_evidence', 3);
    await expect(run(w)).rejects.toThrow('disk on fire');
    expect(await runRows(w)).toEqual([]);
    expect(await jobRunCount(w)).toBe(0);

    const retry = new RetentionService(new AuditService(db));
    retry.registerHandler(new FakeHandler('fake.failing', 'leave_evidence', 1));
    await inTx(w, (tx) => retry.runFor(tx, w.scope, RUN_DATE));
    expect(rowOf(await runRows(w), 'leave_evidence')).toMatchObject({
      outcome: 'purged',
      purged_count: 1,
    });
    expect(await jobRunCount(w)).toBe(1);
  });
});

describe('the retention status reads', () => {
  it('N8 status lists six classes with months, version and the last run; runs are listed newest first', async () => {
    const w = await newWorld();
    w.service.registerHandler(new FakeHandler('fake.photo', 'checkin_photo', 3));
    await setRetention(db, w.scope, w.userId, 'checkin_photo', 6);
    await run(w, '2026-12-04');
    await run(w);

    const status = RetentionStatusDtoSchema.parse(
      await inTx(w, (tx) => w.service.status(tx, w.scope)),
    );
    expect(status.classes.map((c) => c.dataClass)).toEqual([...RETENTION_DATA_CLASSES]);
    const photo = status.classes.find((c) => c.dataClass === 'checkin_photo');
    expect(photo).toMatchObject({ months: 6, version: 1 });
    expect(photo?.lastRun).toMatchObject({ runDate: RUN_DATE, outcome: 'nothing_due' });
    const punches = status.classes.find((c) => c.dataClass === 'raw_punches');
    expect(punches).toMatchObject({ months: null, version: null });
    expect(punches?.lastRun).toMatchObject({ runDate: RUN_DATE, outcome: 'not_set' });

    const all = await inTx(w, (tx) => w.service.listRuns(tx, w.scope, { limit: 50, offset: 0 }));
    expect(all.total).toBe(12);
    expect(all.items).toHaveLength(12);
    expect(all.items[0]?.runDate).toBe(RUN_DATE);
    expect(all.items[11]?.runDate).toBe('2026-12-04');
    expect(all.items.slice(0, 6).map((r) => r.dataClass)).toEqual(
      [...RETENTION_DATA_CLASSES].sort(),
    );
    const page = await inTx(w, (tx) => w.service.listRuns(tx, w.scope, { limit: 2, offset: 6 }));
    expect(page.total).toBe(12);
    expect(page.items.map((r) => r.runDate)).toEqual(['2026-12-04', '2026-12-04']);
    const purged = all.items.find((r) => r.outcome === 'purged');
    expect(purged).toMatchObject({
      runDate: '2026-12-04',
      dataClass: 'checkin_photo',
      purgedCount: 3,
    });
  });

  it('N9 registering the same handler key twice throws', async () => {
    const w = await newWorld();
    w.service.registerHandler(new FakeHandler('fake.photo', 'checkin_photo', 1));
    expect(() =>
      w.service.registerHandler(new FakeHandler('fake.photo', 'checkin_location', 1)),
    ).toThrow('retention handler already registered: fake.photo');
  });
});
