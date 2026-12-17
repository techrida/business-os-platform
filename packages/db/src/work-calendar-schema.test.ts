// 0375_work_calendar (P7 unit H09) with src/schema/work-calendar.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/work-calendar-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the migrated tables (columns, constraints and indexes by name);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * one holiday per date and audience, one default calendar per entity, one row per BS year;
//   * weekend rules never overlap and a day is never both a weekend day and a half day.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set per
// transaction.
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  holidays,
  holidayYears,
  workCalendars,
  workCalendarWeekendRules,
} from './schema/work-calendar.js';
import {
  catalogShape,
  drizzleCatalogShape,
  sortedCatalogShape,
} from './testing/catalog-shape.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const DRIZZLE: Record<string, PgTable> = {
  work_calendars: workCalendars,
  work_calendar_weekend_rules: workCalendarWeekendRules,
  holidays,
  holiday_years: holidayYears,
};

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

const inTx = <T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> =>
  inFixtureTx(pool, scope, fn);

/** A tenant with its default entity, one staff user, and a default calendar holding the open Saturday rule. */
async function newCalendar(): Promise<Scope & { userId: string; calendarId: string }> {
  const entity = await createTenantWithEntity(app);
  const scope = { tenantId: entity.tenantId, organizationId: entity.organizationId };
  const { userId } = await createStaffUser(app, { ...scope, idpOrgId: entity.idpOrgId });
  const calendarId = await inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
       VALUES ($1, $2, 'Company calendar', true) RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const id = rows[0]?.id ?? '';
    await c.query(
      `INSERT INTO app.work_calendar_weekend_rules (tenant_id, organization_id, calendar_id, effective_from, weekend_days)
       VALUES ($1, $2, $3, DATE '2000-01-01', '{6}')`,
      [scope.tenantId, scope.organizationId, id],
    );
    return id;
  });
  return { ...scope, userId, calendarId };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0375 and src/schema/work-calendar.ts', () => {
  it.each(Object.keys(DRIZZLE))('the Drizzle tables describe the SQL of 0375: %s', async (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sortedCatalogShape(drizzleCatalogShape(table))).toEqual(
      sortedCatalogShape(await catalogShape(owner, name)),
    );
  });

  it('keeps the EXCLUDE constraint of the weekend rules', async () => {
    const { rows } = await owner.query<{ type: string }>(
      `SELECT contype AS type FROM pg_constraint WHERE conname = 'work_calendar_weekend_rules_no_overlap'`,
    );
    expect(rows).toEqual([{ type: 'x' }]);
  });

  it('checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('one holiday per date and audience; one default calendar; one year row', async () => {
    const s = await newCalendar();
    const insertHoliday = (audience: string) =>
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.holidays (tenant_id, organization_id, calendar_id, holiday_date, name, audience, bs_year, created_by)
           VALUES ($1, $2, $3, DATE '2026-12-08', 'Test Holiday', $4, 2083, $5)`,
          [s.tenantId, s.organizationId, s.calendarId, audience, s.userId],
        ),
      );
    const insertYear = () =>
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.holiday_years (tenant_id, organization_id, calendar_id, bs_year) VALUES ($1, $2, $3, 2083)`,
          [s.tenantId, s.organizationId, s.calendarId],
        ),
      );
    await insertHoliday('all');
    await expect(insertHoliday('all')).rejects.toMatchObject({
      code: '23505',
      constraint: 'holidays_tenant_org_calendar_date_audience_unique',
    });
    await expect(insertHoliday('female')).resolves.toBeDefined();
    await expect(
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default) VALUES ($1, $2, 'Second', true)`,
          [s.tenantId, s.organizationId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'work_calendars_one_default_per_entity' });
    await insertYear();
    await expect(insertYear()).rejects.toMatchObject({
      code: '23505',
      constraint: 'holiday_years_tenant_org_calendar_bs_year_unique',
    });
  });

  it('weekend rules never overlap and keep their days apart', async () => {
    const s = await newCalendar();
    const insertRule = (from: string, weekend: string, half: string) =>
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.work_calendar_weekend_rules (tenant_id, organization_id, calendar_id, effective_from, weekend_days, half_days)
           VALUES ($1, $2, $3, $4::date, $5::smallint[], $6::smallint[])`,
          [s.tenantId, s.organizationId, s.calendarId, from, weekend, half],
        ),
      );
    await expect(insertRule('2026-12-10', '{6}', '{}')).rejects.toMatchObject({
      code: '23P01',
      constraint: 'work_calendar_weekend_rules_no_overlap',
    });
    // Close the open rule so the next inserts reach the days check, not the EXCLUDE.
    await inTx(app, s, (c) =>
      c.query(
        `UPDATE app.work_calendar_weekend_rules SET effective_to = DATE '2026-12-09' WHERE calendar_id = $1`,
        [s.calendarId],
      ),
    );
    await expect(insertRule('2026-12-10', '{6}', '{6}')).rejects.toMatchObject({
      code: '23514',
      constraint: 'work_calendar_weekend_rules_days_check',
    });
    await expect(insertRule('2026-12-10', '{8}', '{}')).rejects.toMatchObject({
      code: '23514',
      constraint: 'work_calendar_weekend_rules_days_check',
    });
    await expect(
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.holiday_years (tenant_id, organization_id, calendar_id, bs_year, status) VALUES ($1, $2, $3, 2084, 'published')`,
          [s.tenantId, s.organizationId, s.calendarId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'holiday_years_published_check' });
  });
});
