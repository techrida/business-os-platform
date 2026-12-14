// 0425_attendance_checkins (P7 unit H18), with src/schema/attendance-checkins.ts. Run with:
//   pnpm --filter @bos/db exec vitest run src/attendance-checkins-schema.test.ts
//
// What must hold:
//   * D1 the two Drizzle tables describe the SQL (columns, constraints and indexes by name);
//   * D2 the tenancy, audit and RLS checkers find nothing;
//   * D3 only one consent is live per employee and withdrawal times are valid;
//   * D4 location columns follow their status and the audit trail redacts coordinates.
// Writes run as bos_app inside a transaction with all five bos settings; the fixture user, employees and document
// are inserted as bos_owner first.
import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { attendanceCheckins, attendanceConsents } from './schema/attendance-checkins.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TABLES: Record<string, PgTable> = {
  attendance_consents: attendanceConsents,
  attendance_checkins: attendanceCheckins,
};
const OWN_TABLES = Object.keys(TABLES).map((name) => `app.${name}`);

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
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
  photoDocumentId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:attendance-checkins-schema-test'],
      ['bos.correlation_id', `attendance-checkins-schema-test:${randomUUID()}`],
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
  const photoDocumentId = randomUUID();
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
    await c.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, $3, 'test_memo', $4)`,
      [photoDocumentId, scope.tenantId, scope.organizationId, randomUUID()],
    );
  });
  return { scope, userId, e1, e2, photoDocumentId };
}

async function insertConsent(w: World, employeeId: string): Promise<string> {
  return inTx(app, w.scope, async (c) => {
    const result = await c.query<{ id: string }>(
      `INSERT INTO app.attendance_consents
         (tenant_id, organization_id, employee_id, consent_version, text_sha256)
       VALUES ($1, $2, $3, 1, $4) RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, employeeId, 'a'.repeat(64)],
    );
    return result.rows[0]!.id;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses writes without an actor; plain fixture queries get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:attendance-checkins-schema-test'],
    ['bos.correlation_id', 'attendance-checkins-schema-test-0001'],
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

describe('attendance consents and check-ins (0425)', () => {
  it('D1 the Drizzle tables describe the SQL of 0425', async () => {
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
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tables = await owner.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'app' AND table_name = ANY($1::text[])`,
      [Object.keys(TABLES)],
    );
    expect(tables.rows.map((r) => `app.${r.table_name}`).sort()).toEqual([...OWN_TABLES].sort());

    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    const rls = (await checkRls(owner)).filter((v) => OWN_TABLES.includes(v.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 one live consent per employee', async () => {
    const w = await newWorld();
    const first = await insertConsent(w, w.e1);

    await expect(insertConsent(w, w.e1)).rejects.toMatchObject({
      code: '23505',
      constraint: 'attendance_consents_one_live_per_employee',
    });

    await inTx(app, w.scope, (c) =>
      c.query(
        `UPDATE app.attendance_consents
            SET withdrawn_at = accepted_at + interval '1 minute'
          WHERE id = $1`,
        [first],
      ),
    );
    await expect(insertConsent(w, w.e1)).resolves.toBeTruthy();

    await expect(
      inTx(app, w.scope, (c) =>
        c.query(
          `INSERT INTO app.attendance_consents
             (tenant_id, organization_id, employee_id, consent_version, text_sha256, accepted_at, withdrawn_at)
           VALUES ($1, $2, $3, 1, $4, '2026-12-07T09:00:00Z', '2026-12-07T08:59:59Z')`,
          [w.scope.tenantId, w.scope.organizationId, w.e2, 'b'.repeat(64)],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_consents_withdrawn_check' });
  });

  it('D4 location columns follow the status; coordinates are redacted from the audit trail', async () => {
    const w = await newWorld();
    const consentId = await insertConsent(w, w.e1);
    const insertCheckin = (values: {
      locationStatus: string;
      latitude: number | null;
      longitude: number | null;
      accuracyM: number | null;
      photoDocumentId?: string | null;
      photoStatus?: string;
    }) =>
      inTx(app, w.scope, async (c) => {
        const result = await c.query<{ id: string }>(
          `INSERT INTO app.attendance_checkins
             (tenant_id, organization_id, employee_id, direction, work_date, location_status, latitude, longitude,
              accuracy_m, photo_document_id, photo_status, work_mode, consent_id)
           VALUES ($1, $2, $3, 'in', '2026-12-07', $4, $5, $6, $7, $8, $9, 'office', $10)
           RETURNING id`,
          [
            w.scope.tenantId,
            w.scope.organizationId,
            w.e1,
            values.locationStatus,
            values.latitude,
            values.longitude,
            values.accuracyM,
            values.photoDocumentId ?? null,
            values.photoStatus ?? 'not_collected',
            consentId,
          ],
        );
        return result.rows[0]!.id;
      });

    await expect(
      insertCheckin({
        locationStatus: 'captured',
        latitude: null,
        longitude: null,
        accuracyM: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_checkins_location_check' });
    await expect(
      insertCheckin({
        locationStatus: 'denied',
        latitude: 27.7172,
        longitude: 85.324,
        accuracyM: 12,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_checkins_location_check' });
    await expect(
      insertCheckin({
        locationStatus: 'captured',
        latitude: 91,
        longitude: 85.324,
        accuracyM: 12,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_checkins_coordinates_check' });

    const checkinId = await insertCheckin({
      locationStatus: 'captured',
      latitude: 27.7172,
      longitude: 85.324,
      accuracyM: 12,
      photoDocumentId: w.photoDocumentId,
      photoStatus: 'clean',
    });
    const audit = await owner.query<{ after: Record<string, unknown> | null }>(
      `SELECT after FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'attendance_checkins' AND entity_id = $2`,
      [w.scope.tenantId, checkinId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.after ?? {}).not.toHaveProperty('latitude');
    expect(audit.rows[0]?.after ?? {}).not.toHaveProperty('longitude');
  });
});

