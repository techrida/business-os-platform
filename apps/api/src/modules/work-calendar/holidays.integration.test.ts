// Integration test of HolidaysService on a real Postgres (P7 unit H09): holidays saved in AD with their BS year, the
// duplicate rule, the year's publish state and revision, the change listeners, stale versions and entity scoping.
// The tests run in order on one entity (A1) and build on each other. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/work-calendar/holidays.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { HolidayDtoSchema, HolidayYearDtoSchema, type CreateHolidayBody } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { bsMonthRange, formatBs } from '@bos/locale';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { HolidaysService } from './holidays.service';
import { instantOf } from './work-calendar.rules';
import { WorkCalendarService, type WorkCalendarChange } from './work-calendar.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let tenantId = '';
let actingUserId = '';

/** The acting entity of the fake caller; each test sets it. */
const current: { scope: TxScope } = { scope: { tenantId: '', organizationId: '' } };
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: actingUserId, correlationId: 'test-corr' },
    principal: {
      userId: actingUserId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map([['calendar.manage', 'all']]),
    } satisfies Principal,
  }),
};

const listener = {
  key: 'test',
  onCalendarChanged: vi.fn((..._args: unknown[]) => Promise.resolve()),
};
const changes = (): WorkCalendarChange[] =>
  listener.onCalendarChanged.mock.calls.map((call) => call[2] as WorkCalendarChange);

let calendar: WorkCalendarService;
let holidaysSvc: HolidaysService;

/** A new legal entity of the test tenant, created after the migration, so it starts with no calendar. */
async function newEntity(): Promise<TxScope> {
  const id = randomUUID();
  await withTx(db, { tenantId, organizationId: id }, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    ),
  );
  return { tenantId, organizationId: id };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  tenantId = tenant.tenantId;
  const { userId } = await createStaffUser(appPool, {
    tenantId,
    organizationId: tenant.organizationId,
    idpOrgId: tenant.idpOrgId,
  });
  actingUserId = userId;
  calendar = new WorkCalendarService(db, caller);
  holidaysSvc = new HolidaysService(db, caller, calendar);
  calendar.registerChangeListener(listener);
});

beforeEach(() => {
  listener.onCalendarChanged.mockClear();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

const holiday = (
  holidayDate: string,
  extra: Partial<CreateHolidayBody> = {},
): CreateHolidayBody => ({
  holidayDate,
  name: 'Test Holiday',
  kind: 'public',
  audience: 'all',
  halfDay: false,
  ...extra,
});

describe('HolidaysService', () => {
  let a1: TxScope;
  let a2: TxScope;
  let firstId = '';

  beforeAll(async () => {
    a1 = await newEntity();
    a2 = await newEntity();
  });

  beforeEach(() => {
    current.scope = a1;
  });

  it('a holiday is saved in AD with its BS year and date; a retry returns it', async () => {
    const first = await holidaysSvc.create(holiday('2026-12-08'), 'k1');
    const again = await holidaysSvc.create(holiday('2026-12-08'), 'k1');
    expect(() => HolidayDtoSchema.parse(first)).not.toThrow();
    expect(first).toMatchObject({
      holidayDate: '2026-12-08',
      bsYear: 2083,
      bs: formatBs(instantOf('2026-12-08'), 'YYYY-MM-DD'),
    });
    expect(again.id).toBe(first.id);
    firstId = first.id;
    const { rows } = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.holidays WHERE tenant_id = $1 AND organization_id = $2',
      [a1.tenantId, a1.organizationId],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    const calendars = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.work_calendars WHERE tenant_id = $1 AND organization_id = $2 AND is_default',
      [a1.tenantId, a1.organizationId],
    );
    expect(calendars.rows.map((r) => r.id)).toEqual([first.calendarId]);
  });

  it('a second holiday on the same date for the same people answers 409', async () => {
    await expect(holidaysSvc.create(holiday('2026-12-08'), 'k2')).rejects.toMatchObject({
      status: 409,
      response: { code: 'holiday_exists' },
    });
    await expect(
      holidaysSvc.create(holiday('2026-12-08', { audience: 'female' }), 'k3'),
    ).resolves.toMatchObject({
      audience: 'female',
    });
  });

  it('the year lists its holidays; an empty year is a draft at revision 0', async () => {
    const year = await holidaysSvc.year(2083);
    expect(year).toMatchObject({ bsYear: 2083, status: 'draft', revision: 0, publishedAt: null });
    expect(year.holidays.map((h) => h.audience)).toEqual(['all', 'female']);
    expect(await holidaysSvc.year(2084)).toEqual({
      bsYear: 2084,
      status: 'draft',
      revision: 0,
      publishedAt: null,
      holidays: [],
    });
  });

  it('publishing a year sets it published at revision 1 and runs the listeners over the whole BS year', async () => {
    const year = await holidaysSvc.publish(2083);
    expect(year).toMatchObject({ bsYear: 2083, status: 'published', revision: 1 });
    expect(year.publishedAt).not.toBeNull();
    expect(() => HolidayYearDtoSchema.parse(year)).not.toThrow();
    expect(changes()).toEqual([
      { kind: 'holiday', from: bsMonthRange(2083, 1).start, to: bsMonthRange(2083, 12).end },
    ]);
  });

  it('a change to a published year adds one to the revision and tells the listeners the day', async () => {
    const added = await holidaysSvc.create(holiday('2026-12-20', { name: 'Added Day' }), 'k4');
    expect((await holidaysSvc.year(2083)).revision).toBe(2);
    const moved = await holidaysSvc.update(added.id, {
      expectedVersion: added.version,
      holiday: { holidayDate: '2026-12-21' },
    });
    expect(moved.holidayDate).toBe('2026-12-21');
    expect((await holidaysSvc.year(2083)).revision).toBe(3);
    await holidaysSvc.remove(added.id, { expectedVersion: moved.version });
    expect((await holidaysSvc.year(2083)).revision).toBe(4);
    expect(changes()).toEqual([
      { kind: 'holiday', from: '2026-12-20', to: '2026-12-20' },
      { kind: 'holiday', from: '2026-12-20', to: '2026-12-21' },
      { kind: 'holiday', from: '2026-12-21', to: '2026-12-21' },
    ]);
  });

  it('a change to a draft year moves nothing and tells nobody', async () => {
    await holidaysSvc.create(holiday('2027-05-01'), 'k5');
    expect(await holidaysSvc.year(2084)).toMatchObject({ status: 'draft', revision: 0 });
    expect(listener.onCalendarChanged).not.toHaveBeenCalled();
  });

  it('stale versions, other entities and moves across BS years are refused', async () => {
    await expect(
      holidaysSvc.update(firstId, { expectedVersion: 2, holiday: { name: 'Renamed' } }),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(holidaysSvc.remove(firstId, { expectedVersion: 2 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'conflict' },
    });
    current.scope = a2;
    await expect(
      holidaysSvc.update(firstId, { expectedVersion: 1, holiday: { name: 'Renamed' } }),
    ).rejects.toMatchObject({
      status: 404,
    });
    current.scope = a1;
    await expect(
      holidaysSvc.update(firstId, { expectedVersion: 1, holiday: { holidayDate: '2027-05-01' } }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('a delete with no version is 400 in its own entity and 404 from another entity', async () => {
    current.scope = a2;
    await expect(holidaysSvc.remove(firstId, {})).rejects.toMatchObject({ status: 404 });
    current.scope = a1;
    await expect(holidaysSvc.remove(firstId, {})).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request' },
    });
  });
  it('a bad edit body is 400 in its own entity and 404 from another entity', async () => {
    current.scope = a2;
    await expect(holidaysSvc.update(firstId, { holiday: 'nope' })).rejects.toMatchObject({
      status: 404,
    });
    current.scope = a1;
    await expect(holidaysSvc.update(firstId, { holiday: 'nope' })).rejects.toMatchObject({
      status: 400,
    });
  });
});
