// Integration test of WorkCalendarService on a real Postgres (P7 unit H09): the Saturday default of an entity with no
// calendar, working-day counts, unpublished BS years, weekend rules over time, the gender lookup and entity scoping.
// Real: migrations, bos_app queries, the services. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/work-calendar/work-calendar.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { WeekendRuleDtoSchema, WorkingDaysDtoSchema } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { formatBs } from '@bos/locale';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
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

describe('WorkCalendarService', () => {
  it('an entity with no calendar reads the Saturday default', async () => {
    current.scope = await newEntity();
    const days = await calendar.days({ from: '2026-12-06', to: '2026-12-12' });
    expect(days.map((d) => [d.date, d.kind])).toEqual([
      ['2026-12-06', 'workday'],
      ['2026-12-07', 'workday'],
      ['2026-12-08', 'workday'],
      ['2026-12-09', 'workday'],
      ['2026-12-10', 'workday'],
      ['2026-12-11', 'workday'],
      ['2026-12-12', 'weekend'],
    ]);
    expect(days.every((d) => !d.published)).toBe(true);
    expect(days[0]?.bs).toBe(formatBs(instantOf('2026-12-06'), 'YYYY-MM-DD'));
    expect(await calendar.listWeekendRules()).toEqual([]);
  });

  it('working days of a range', async () => {
    current.scope = await newEntity();
    await calendar.putWeekendRule({ effectiveFrom: '2026-01-01', weekendDays: [6], halfDays: [] });
    const counted = await calendar.workingDays({ from: '2026-12-06', to: '2026-12-12' });
    expect(counted.days).toBe('6.00');
    expect(() => WorkingDaysDtoSchema.parse(counted)).not.toThrow();
  });

  it('a range that touches an unpublished BS year says so', async () => {
    current.scope = await newEntity();
    const week = { from: '2026-12-06', to: '2026-12-12' };
    expect((await calendar.workingDays(week)).unpublishedBsYears).toEqual([2083]);
    await holidaysSvc.publish(2083);
    expect((await calendar.workingDays(week)).unpublishedBsYears).toEqual([]);
    expect(
      (await calendar.workingDays({ from: '2027-04-10', to: '2027-04-20' })).unpublishedBsYears,
    ).toEqual([2084]);
  });

  describe('weekend rules over time', () => {
    let scope: TxScope;

    it('the first save creates the calendar and confirms the weekend', async () => {
      scope = await newEntity();
      current.scope = scope;
      const rules = await calendar.putWeekendRule({
        effectiveFrom: '2026-12-01',
        weekendDays: [6],
        halfDays: [],
      });
      expect(rules.map((r) => [r.effectiveFrom, r.effectiveTo, r.confirmed])).toEqual([
        ['2000-01-01', '2026-11-30', false],
        ['2026-12-01', null, true],
      ]);
      expect(rules[1]?.createdBy).toBe(actingUserId);
      expect(() => rules.map((r) => WeekendRuleDtoSchema.parse(r))).not.toThrow();
    });

    it('a new weekend starts on its date and the old one ends the day before; a retry changes nothing; an earlier date is refused', async () => {
      current.scope = scope;
      const body = { effectiveFrom: '2027-01-01', weekendDays: [6, 7], halfDays: [] };
      const first = await calendar.putWeekendRule(body);
      expect(first).toHaveLength(3);
      expect(first[1]?.effectiveTo).toBe('2026-12-31');
      expect(first[2]).toMatchObject({
        effectiveFrom: '2027-01-01',
        effectiveTo: null,
        weekendDays: [6, 7],
      });
      const again = await calendar.putWeekendRule(body);
      expect(again).toEqual(first);
      await expect(
        calendar.putWeekendRule({ ...body, effectiveFrom: '2026-12-15' }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'conflict' },
      });
      expect(changes()).toEqual([{ kind: 'weekend_rule', from: '2027-01-01', to: null }]);
    });
  });

  it('employee counts need a gender lookup; with one, audience holidays apply', async () => {
    const scope = await newEntity();
    current.scope = scope;
    await holidaysSvc.create(
      {
        holidayDate: '2026-12-08',
        name: 'Women Day',
        kind: 'public',
        audience: 'female',
        halfDay: false,
      },
      randomUUID(),
    );
    const count = () =>
      withTx(
        db,
        scope,
        systemActor('test'),
        (tx) =>
          calendar.workingDaysBetween(tx, scope, '2026-12-06', '2026-12-12', {
            employeeId: randomUUID(),
          }),
        READ_ONLY,
      );
    await expect(count()).rejects.toMatchObject({ status: 400 });
    calendar.registerGenderLookup({ genderOf: () => Promise.resolve('female') });
    expect((await count()).days).toBe('5.00');
  });

  it("another entity's calendar is not read; a long range is refused", async () => {
    const a1 = await newEntity();
    current.scope = await newEntity();
    await holidaysSvc.create(
      {
        holidayDate: '2026-12-08',
        name: 'Other Entity Day',
        kind: 'company',
        audience: 'all',
        halfDay: false,
      },
      randomUUID(),
    );
    current.scope = a1;
    const days = await calendar.days({ from: '2026-12-06', to: '2026-12-12' });
    expect(days.find((d) => d.date === '2026-12-08')).toMatchObject({
      kind: 'workday',
      holidayName: null,
    });
    await expect(calendar.days({ from: '2026-01-01', to: '2027-03-01' })).rejects.toMatchObject({
      status: 400,
    });
  });
});
