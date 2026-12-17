import { randomUUID } from 'node:crypto';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls } from './check-rls.js';
import { checkTenancy } from './check-tenancy.js';
import {
  ATTENDANCE_DAY_EXCEPTION_CODES,
  ATTENDANCE_DAY_KINDS,
  ATTENDANCE_DAY_STATUSES,
  attendanceDays,
} from './schema/attendance-days.js';
import {
  catalogShape,
  drizzleCatalogShape,
  sortedCatalogShape,
} from './testing/catalog-shape.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

const inTx = <T>(
  pool: Pool,
  scope: { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> => inFixtureTx(pool, scope, fn);

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('attendance_days (0455)', () => {
  it('D1 the Drizzle table describes the SQL of 0455', async () => {
    expect(ATTENDANCE_DAY_KINDS).toEqual(['workday', 'weekend', 'holiday']);
    expect(ATTENDANCE_DAY_STATUSES).toEqual([
      'present',
      'half_day',
      'absent',
      'on_leave',
      'holiday',
      'weekend',
      'incomplete',
    ]);
    expect(ATTENDANCE_DAY_EXCEPTION_CODES).toEqual([
      'missing_checkout',
      'late_beyond_grace',
      'absent_without_leave',
      'photo_missing',
      'no_shift',
      'calendar_unpublished',
    ]);
    expect(getTableConfig(attendanceDays).schema).toBe('app');
    const drizzle = drizzleCatalogShape(attendanceDays);
    expect(sortedCatalogShape(await catalogShape(owner, 'attendance_days'))).toEqual(
      sortedCatalogShape({
        ...drizzle,
        constraints: [
          ...drizzle.constraints,
          // H22 migration 0465 adds the FK to attendance_periods in SQL only (the Drizzle table has no FK).
          'attendance_days_period_fk',
        ],
      }),
    );
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    expect(await checkTenancy(owner)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    expect((await checkRls(owner)).filter((v) => v.table === 'app.attendance_days')).toEqual([]);
  });

  it('D3 one day per employee; kinds, statuses and minutes are checked; ignored updates are silent', async () => {
    const org = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, org);
    const scope = { tenantId: org.tenantId, organizationId: org.organizationId };
    const employeeId = randomUUID();
    const dayId = randomUUID();
    await inTx(owner, scope, (c) =>
      c.query(
        `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, user_id) VALUES ($1, $2, $3, 'ATT-1', 'Attendance Employee', $4)`,
        [employeeId, scope.tenantId, scope.organizationId, userId],
      ),
    );
    const insert = (status: string, dayKind: string, worked = 0, id = randomUUID()) =>
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.attendance_days (id, tenant_id, organization_id, employee_id, work_date, day_kind, status, worked_minutes) VALUES ($1, $2, $3, $4, '2026-12-07', $5, $6, $7)`,
          [id, scope.tenantId, scope.organizationId, employeeId, dayKind, status, worked],
        ),
      );
    await insert('absent', 'workday', 0, dayId);
    await expect(insert('absent', 'workday')).rejects.toMatchObject({
      code: '23505',
      constraint: 'attendance_days_tenant_org_employee_date_unique',
    });
    await expect(insert('late', 'workday')).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_days_status_check',
    });
    await expect(insert('present', 'half_day')).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_days_day_kind_check',
    });
    await expect(insert('present', 'workday', -1)).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_days_minutes_check',
    });
    const before = await owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit.audit_events WHERE entity_type = 'attendance_days' AND entity_id = $1`,
      [dayId],
    );
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.attendance_days SET computed_at = now(), calc_version = calc_version + 1, updated_at = now() WHERE id = $1`,
        [dayId],
      ),
    );
    const after = await owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit.audit_events WHERE entity_type = 'attendance_days' AND entity_id = $1`,
      [dayId],
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });
});
