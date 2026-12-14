// 0420_attendance_devices_imports (P7 unit H17), with src/schema/attendance.ts. Run with:
//   pnpm --filter @bos/db exec vitest run src/attendance-schema.test.ts
//
// What must hold:
//   * D1 the Drizzle tables describe the SQL (columns, constraints, indexes by name); the overlap exclusion and the
//     append-only guard trigger exist, and the guard function is not executable by PUBLIC;
//   * D2 checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * D3 the raw table refuses UPDATE and DELETE as the application role and the guard refuses them for the owner;
//   * D4 the owner function purges only the transaction's own tenant and entity, only before the cut-off, and
//     resets its flag; a missing or cleared scope setting is refused as a privilege error, not a cast error;
//   * D5 the mapping exclusion, the batch state rules and the tenant-wide serial number are enforced.
// Writes run as bos_app (row-level security on, the acting tenant and entity set) except the fixtures and the two
// rows that need row-level security switched off: those are inserted as bos_owner or with that role's test login.
import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  attendanceDevices,
  attendanceDeviceUsers,
  attendanceImportBatches,
  attendanceImportErrors,
  rawAttendanceLogs,
} from './schema/attendance.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TABLES: Record<string, PgTable> = {
  attendance_devices: attendanceDevices,
  attendance_device_users: attendanceDeviceUsers,
  attendance_import_batches: attendanceImportBatches,
  raw_attendance_logs: rawAttendanceLogs,
  attendance_import_errors: attendanceImportErrors,
};

const OWN_TABLES = Object.keys(TABLES).map((name) => `app.${name}`);

let testDb: TestDatabase;
/** bos_owner: migrations, the fixtures' rows, and the statements that must get past the application role. */
let owner: Pool;
/** bos_app with row-level security: the role the API runs as. */
let app: Pool;
/** bos_app's rights without row-level security, for the fixtures that write outside a tenant scope. */
let noRls: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface World {
  scope: Scope;
  userId: string;
  e1: string;
  e2: string;
}

/** Runs fn in one transaction on `pool`, with the actor and the acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:attendance-schema-test'],
      ['bos.correlation_id', `attendance-schema-test:${randomUUID()}`],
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

async function newWorld(): Promise<World> {
  const org = await createTenantWithEntity(noRls);
  const { userId } = await createStaffUser(noRls, org);
  const scope = { tenantId: org.tenantId, organizationId: org.organizationId };
  const e1 = randomUUID();
  const e2 = randomUUID();
  await inTx(owner, scope, async (c) => {
    for (const [id, no] of [
      [e1, 'E-1'],
      [e2, 'E-2'],
    ] as const) {
      await c.query(
        `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name)
         VALUES ($1, $2, $3, $4, $4)`,
        [id, scope.tenantId, scope.organizationId, no],
      );
    }
  });
  return { scope, userId, e1, e2 };
}

async function insertDevice(
  w: World,
  o: { serialNo?: string; status?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_devices (id, tenant_id, organization_id, name, serial_no, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        `Device ${id}`,
        o.serialNo ?? `SN-${id}`,
        o.status ?? 'active',
        w.userId,
      ],
    ),
  );
  return id;
}

async function insertBatch(
  w: World,
  deviceId: string,
  o: { status?: string; committedAt?: string | null; rows?: unknown } = {},
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_import_batches (id, tenant_id, organization_id, device_id, format, status,
         committed_at, rows, imported_by)
       VALUES ($1, $2, $3, $4, 'zk_attlog', $5, $6, $7, $8)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        deviceId,
        o.status ?? 'previewed',
        o.committedAt ?? null,
        o.rows === undefined ? null : JSON.stringify(o.rows),
        w.userId,
      ],
    ),
  );
  return id;
}

async function insertRaw(
  w: World,
  o: { deviceId: string; batchId: string; deviceUserId?: string; punchedAt: string },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.raw_attendance_logs (id, tenant_id, organization_id, device_id, device_user_id, punched_at,
         punch_type, verify_mode, batch_id, payload_hash)
       VALUES ($1, $2, $3, $4, $5, $6, '0', '1', $7, $8)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        o.deviceId,
        o.deviceUserId ?? '101',
        o.punchedAt,
        o.batchId,
        `${randomUUID()}${randomUUID()}`,
      ],
    ),
  );
  return id;
}

async function insertMapping(
  w: World,
  o: {
    deviceId: string | null;
    deviceUserId: string;
    employeeId: string;
    from: string;
    to?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_device_users (id, tenant_id, organization_id, device_id, device_user_id,
         employee_id, effective_from, effective_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        o.deviceId,
        o.deviceUserId,
        o.employeeId,
        o.from,
        o.to ?? null,
        w.userId,
      ],
    ),
  );
  return id;
}

async function insertError(
  w: World,
  o: { batchId: string; lineNo?: number; status?: string; resolvedBy?: string | null },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_import_errors (id, tenant_id, organization_id, batch_id, line_no, raw_line,
         error_code, status, resolved_by)
       VALUES ($1, $2, $3, $4, $5, 'bad line', 'bad_format', $6, $7)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        o.batchId,
        o.lineNo ?? 1,
        o.status ?? 'open',
        o.resolvedBy ?? null,
      ],
    ),
  );
  return id;
}

/** A second legal entity of an existing tenant (the fixtures create only the default entity). */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await inTx(owner, { tenantId, organizationId: id }, (c) =>
    c.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, tenantId, `E-${id}`],
    ),
  );
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain pool queries (fixtures) get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:attendance-schema-test'],
    ['bos.correlation_id', 'attendance-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  noRls = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await noRls?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('attendance devices, mappings, imports and the raw log (0420)', () => {
  it('D1 the Drizzle tables describe the SQL of 0420', async () => {
    for (const [name, table] of Object.entries(TABLES)) {
      const config = getTableConfig(table);
      expect(config.schema).toBe('app');
      const columns = await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = $1`,
        [name],
      );
      expect(columns.rows.map((r) => r.column_name).sort(), name).toEqual(
        config.columns.map((c) => c.name).sort(),
      );
      const constraints = await owner.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
        [`app.${name}`],
      );
      expect(constraints.rows.map((r) => r.conname).sort(), name).toEqual(
        [
          ...config.foreignKeys.map((fk) => fk.getName()),
          ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
          ...config.checks.map((c) => c.name),
        ].sort(),
      );
      const indexes = await owner.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = $1 AND indexname <> $2
            AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE conrelid = $3::regclass)`,
        [name, `${name}_pkey`, `app.${name}`],
      );
      expect(indexes.rows.map((r) => r.indexname).sort(), name).toEqual(
        config.indexes.map((i) => i.config.name ?? '(unnamed)').sort(),
      );
    }
    // The exclusion has no Drizzle form (C13): it is checked by name, as are the guard and its trigger.
    const exclusion = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid = 'app.attendance_device_users'::regclass AND contype = 'x'`,
    );
    expect(exclusion.rows.map((r) => r.conname)).toEqual(['attendance_device_users_no_overlap']);
    const triggers = await owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'app.raw_attendance_logs'::regclass AND NOT tgisinternal`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toContain('raw_attendance_logs_guard');
    const guard = await owner.query<{ public_can: boolean }>(
      `SELECT has_function_privilege('public', 'app.raw_attendance_logs_guard()', 'EXECUTE') AS public_can`,
    );
    expect(guard.rows).toEqual([{ public_can: false }]);
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    const rls = (await checkRls(owner)).filter((v) => OWN_TABLES.includes(v.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 the raw table refuses UPDATE and DELETE as the application role', async () => {
    const w = await newWorld();
    const device = await insertDevice(w);
    const batch = await insertBatch(w, device);
    const raw = await insertRaw(w, {
      deviceId: device,
      batchId: batch,
      punchedAt: '2026-12-01T09:00:00Z',
    });

    await expect(
      inTx(app, w.scope, (c) =>
        c.query(`UPDATE app.raw_attendance_logs SET punch_type = 'x' WHERE id = $1`, [raw]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      inTx(app, w.scope, (c) =>
        c.query('DELETE FROM app.raw_attendance_logs WHERE id = $1', [raw]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // The owner may reach the table, so the guard is what refuses the statement.
    await expect(
      inTx(owner, w.scope, (c) =>
        c.query(`UPDATE app.raw_attendance_logs SET punch_type = 'x' WHERE id = $1`, [raw]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'raw_attendance_logs_append_only' });
    await expect(
      inTx(owner, w.scope, (c) =>
        c.query('DELETE FROM app.raw_attendance_logs WHERE id = $1', [raw]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'raw_attendance_logs_append_only' });
  });

  it('D4 the owner function purges only its own tenant, before the cut-off', async () => {
    const a = await newWorld();
    const b = await newWorld();
    const aDevice = await insertDevice(a);
    const aBatch = await insertBatch(a, aDevice);
    await insertRaw(a, { deviceId: aDevice, batchId: aBatch, punchedAt: '2026-01-01T00:00:00Z' });
    await insertRaw(a, { deviceId: aDevice, batchId: aBatch, punchedAt: '2026-12-01T00:00:00Z' });
    const bDevice = await insertDevice(b);
    const bBatch = await insertBatch(b, bDevice);
    await insertRaw(b, { deviceId: bDevice, batchId: bBatch, punchedAt: '2026-01-01T00:00:00Z' });

    const c = await app.connect();
    try {
      await c.query('BEGIN');
      for (const [key, value] of [
        ['bos.actor_kind', 'system'],
        ['bos.actor_id', 'system:attendance-schema-test'],
        ['bos.correlation_id', `attendance-schema-test:${randomUUID()}`],
        ['bos.tenant_id', a.scope.tenantId],
        ['bos.organization_id', a.scope.organizationId],
      ]) {
        await c.query('SELECT set_config($1, $2, true)', [key, value]);
      }
      const purged = await c.query<{ n: number }>(
        'SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz) AS n',
        [a.scope.tenantId, a.scope.organizationId, '2026-06-01T00:00:00Z'],
      );
      expect(purged.rows[0]?.n).toBe(1);
      // Another tenant's entity is refused even though the function runs as its owner. The savepoint keeps the
      // transaction alive so the flag the successful call left behind can be read.
      await c.query('SAVEPOINT other_tenant');
      await expect(
        c.query('SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz)', [
          b.scope.tenantId,
          b.scope.organizationId,
          '2026-06-01T00:00:00Z',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT other_tenant');
      const flag = await c.query<{ flag: string | null }>(
        `SELECT current_setting('app.raw_attendance_purge', true) AS flag`,
      );
      expect(flag.rows).toEqual([{ flag: 'off' }]);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }

    const left = await owner.query<{ tenant_id: string; punched_at: Date }>(
      `SELECT tenant_id, punched_at FROM app.raw_attendance_logs
        WHERE tenant_id = ANY($1::uuid[]) ORDER BY punched_at`,
      [[a.scope.tenantId, b.scope.tenantId]],
    );
    expect(left.rows.map((r) => [r.tenant_id, r.punched_at.toISOString()])).toEqual([
      [b.scope.tenantId, '2026-01-01T00:00:00.000Z'],
      [a.scope.tenantId, '2026-12-01T00:00:00.000Z'],
    ]);
  });

  it('D4a a transaction in one entity cannot purge another entity of the same tenant', async () => {
    const a = await newWorld();
    const a2Scope = {
      tenantId: a.scope.tenantId,
      organizationId: await insertEntity(a.scope.tenantId),
    };
    const a2: World = { scope: a2Scope, userId: a.userId, e1: a.e1, e2: a.e2 };
    const aDevice = await insertDevice(a);
    const aBatch = await insertBatch(a, aDevice);
    await insertRaw(a, { deviceId: aDevice, batchId: aBatch, punchedAt: '2026-01-01T00:00:00Z' });
    const a2Device = await insertDevice(a2);
    const a2Batch = await insertBatch(a2, a2Device);
    await insertRaw(a2, {
      deviceId: a2Device,
      batchId: a2Batch,
      punchedAt: '2026-01-01T00:00:00Z',
    });

    await inTx(app, a.scope, async (c) => {
      const purged = await c.query<{ n: number }>(
        'SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz) AS n',
        [a.scope.tenantId, a.scope.organizationId, '2026-06-01T00:00:00Z'],
      );
      expect(purged.rows[0]?.n).toBe(1);
      // The tenant predicate passes for A2, so the entity predicate is what refuses it.
      await c.query('SAVEPOINT other_entity');
      await expect(
        c.query('SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz)', [
          a.scope.tenantId,
          a2Scope.organizationId,
          '2026-06-01T00:00:00Z',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT other_entity');
      const flag = await c.query<{ flag: string | null }>(
        `SELECT current_setting('app.raw_attendance_purge', true) AS flag`,
      );
      expect(flag.rows).toEqual([{ flag: 'off' }]);
    });

    const left = await owner.query<{ organization_id: string }>(
      `SELECT organization_id FROM app.raw_attendance_logs WHERE tenant_id = $1`,
      [a.scope.tenantId],
    );
    expect(left.rows).toEqual([{ organization_id: a2Scope.organizationId }]);
  });

  it('D4b the owner function refuses a missing or cleared tenant or entity setting', async () => {
    const a = await newWorld();
    const device = await insertDevice(a);
    const batch = await insertBatch(a, device);
    await insertRaw(a, { deviceId: device, batchId: batch, punchedAt: '2026-01-01T00:00:00Z' });
    // Exactly at the cut-off: `< p_before` keeps it.
    await insertRaw(a, { deviceId: device, batchId: batch, punchedAt: '2026-06-01T00:00:00Z' });

    const c = await app.connect();
    try {
      await c.query('BEGIN');
      for (const [key, value] of [
        ['bos.actor_kind', 'system'],
        ['bos.actor_id', 'system:attendance-schema-test'],
        ['bos.correlation_id', `attendance-schema-test:${randomUUID()}`],
        ['bos.tenant_id', a.scope.tenantId],
        ['bos.organization_id', a.scope.organizationId],
      ]) {
        await c.query('SELECT set_config($1, $2, true)', [key, value]);
      }
      const purge = () =>
        c.query('SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz)', [
          a.scope.tenantId,
          a.scope.organizationId,
          '2026-06-01T00:00:00Z',
        ]);
      // A pooled session can leave a transaction-local custom setting registered as '' after its reset, so observe
      // the flag here instead of assuming null: a refusal must leave it exactly as the session started.
      const flagInitial = await c.query<{ flag: string | null }>(
        `SELECT current_setting('app.raw_attendance_purge', true) AS flag`,
      );
      // A null argument is refused before any scope check: 22004, not 42501.
      await c.query('SAVEPOINT null_argument');
      await expect(
        c.query('SELECT app.purge_raw_attendance_logs(NULL::uuid, $1::uuid, $2::timestamptz)', [
          a.scope.organizationId,
          '2026-06-01T00:00:00Z',
        ]),
      ).rejects.toMatchObject({ code: '22004' });
      await c.query('ROLLBACK TO SAVEPOINT null_argument');
      const cases: ReadonlyArray<[string, () => Promise<unknown>]> = [
        [
          'cleared tenant',
          async () => {
            await c.query(`SELECT set_config('bos.tenant_id', '', true)`);
            return purge();
          },
        ],
        [
          'cleared entity',
          async () => {
            await c.query(`SELECT set_config('bos.organization_id', '', true)`);
            return purge();
          },
        ],
      ];
      for (const [i, [name, run]] of cases.entries()) {
        await c.query(`SAVEPOINT scope_case_${i}`);
        // 42501, not the 22P02 an empty setting would give a bare ::uuid cast.
        await expect(run(), name).rejects.toMatchObject({ code: '42501' });
        await c.query(`ROLLBACK TO SAVEPOINT scope_case_${i}`);
      }
      // Each refusal happened before the purge flag was set, and the rollbacks restored the valid scope.
      const flagBefore = await c.query<{ flag: string | null }>(
        `SELECT current_setting('app.raw_attendance_purge', true) AS flag`,
      );
      expect(flagBefore.rows).toEqual(flagInitial.rows);
      expect(flagBefore.rows[0]?.flag).not.toBe('on');
      const scopeAfter = await c.query<{ tenant_id: string; organization_id: string }>(
        `SELECT current_setting('bos.tenant_id', true) AS tenant_id,
                current_setting('bos.organization_id', true) AS organization_id`,
      );
      expect(scopeAfter.rows).toEqual([
        { tenant_id: a.scope.tenantId, organization_id: a.scope.organizationId },
      ]);

      const purged = await c.query<{ n: number }>(
        'SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz) AS n',
        [a.scope.tenantId, a.scope.organizationId, '2026-06-01T00:00:00Z'],
      );
      expect(purged.rows[0]?.n).toBe(1);
      const flagAfter = await c.query<{ flag: string | null }>(
        `SELECT current_setting('app.raw_attendance_purge', true) AS flag`,
      );
      expect(flagAfter.rows).toEqual([{ flag: 'off' }]);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }

    // Cleared is not absent: a RESET, or the end of a transaction that set a custom setting, leaves it registered
    // as ''. A session that never set it reports NULL. Each case gets its own brand-new connection, because a
    // pooled one reused from another test can already hold '', and leaves the other scope setting valid.
    const refusedWhenNeverSet = async (missing: 'bos.tenant_id' | 'bos.organization_id') => {
      const freshPool = new Pool({ connectionString: testDb.appUrl, max: 1 });
      const fresh = await freshPool.connect();
      try {
        await fresh.query('BEGIN');
        for (const [key, value] of [
          ['bos.actor_kind', 'system'],
          ['bos.actor_id', 'system:attendance-schema-test'],
          ['bos.correlation_id', `attendance-schema-test:${randomUUID()}`],
        ] as const) {
          await fresh.query('SELECT set_config($1, $2, true)', [key, value]);
        }
        await fresh.query('SELECT set_config($1, $2, true)', [
          missing === 'bos.tenant_id' ? 'bos.organization_id' : 'bos.tenant_id',
          missing === 'bos.tenant_id' ? a.scope.organizationId : a.scope.tenantId,
        ]);
        const absent = await fresh.query<{ value: string | null }>(
          'SELECT current_setting($1, true) AS value',
          [missing],
        );
        expect(absent.rows, missing).toEqual([{ value: null }]);
        await expect(
          fresh.query('SELECT app.purge_raw_attendance_logs($1::uuid, $2::uuid, $3::timestamptz)', [
            a.scope.tenantId,
            a.scope.organizationId,
            '2026-06-01T00:00:00Z',
          ]),
          missing,
        ).rejects.toMatchObject({ code: '42501' });
        await fresh.query('ROLLBACK');
      } catch (error) {
        await fresh.query('ROLLBACK');
        throw error;
      } finally {
        fresh.release();
        await freshPool.end();
      }
    };
    await refusedWhenNeverSet('bos.tenant_id');
    await refusedWhenNeverSet('bos.organization_id');

    const left = await owner.query<{ punched_at: Date }>(
      `SELECT punched_at FROM app.raw_attendance_logs
        WHERE tenant_id = $1 AND organization_id = $2 ORDER BY punched_at`,
      [a.scope.tenantId, a.scope.organizationId],
    );
    expect(left.rows.map((r) => r.punched_at.toISOString())).toEqual(['2026-06-01T00:00:00.000Z']);
  });

  it('D5 mapping, batch and error rules', async () => {
    const w = await newWorld();
    const device = await insertDevice(w);
    const overlap = { code: '23P01', constraint: 'attendance_device_users_no_overlap' };

    // One open-ended mapping of device user 7 for every device; a second one that overlaps is refused.
    await insertMapping(w, {
      deviceId: null,
      deviceUserId: '7',
      employeeId: w.e1,
      from: '2026-12-01',
    });
    await expect(
      insertMapping(w, { deviceId: null, deviceUserId: '7', employeeId: w.e2, from: '2026-12-10' }),
    ).rejects.toMatchObject(overlap);
    // The same device user on one device is another key (the all-devices row is not the device's row).
    await expect(
      insertMapping(w, {
        deviceId: device,
        deviceUserId: '7',
        employeeId: w.e2,
        from: '2026-12-01',
      }),
    ).resolves.toEqual(expect.any(String));
    // After the device's own row that device's range collides, the all-devices row still does not.
    await expect(
      insertMapping(w, {
        deviceId: device,
        deviceUserId: '7',
        employeeId: w.e1,
        from: '2026-12-10',
      }),
    ).rejects.toMatchObject(overlap);

    await expect(
      insertMapping(w, {
        deviceId: null,
        deviceUserId: '8',
        employeeId: w.e1,
        from: '2026-12-02',
        to: '2026-12-01',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_device_users_dates_check' });

    await expect(insertBatch(w, device, { status: 'committed' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_import_batches_committed_check',
    });
    await expect(
      insertBatch(w, device, {
        status: 'committed',
        committedAt: '2026-12-07T06:00:00Z',
        rows: { punches: [], errors: [] },
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_import_batches_rows_check' });

    const preview = await insertBatch(w, device);
    await expect(insertError(w, { batchId: preview, status: 'resolved' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_import_errors_resolved_check',
    });
    await expect(
      insertError(w, { batchId: preview, status: 'resolved', resolvedBy: w.userId }),
    ).resolves.toEqual(expect.any(String));

    const serial = `SN-${randomUUID()}`;
    await insertDevice(w, { serialNo: serial });
    await expect(insertDevice(w, { serialNo: serial })).rejects.toMatchObject({
      code: '23505',
      constraint: 'attendance_devices_tenant_serial_no_unique',
    });
  });
});
