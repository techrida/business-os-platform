// Consolidated P7 people-lane route-smoke e2e suite: shares one AppModule boot and seeded org
// across the 9 read/guard route-smoke specs (attendance corrections/days/exceptions, expense
// handoffs, travel advances, leave requests & team calendar, performance reviews & moderation).
import { randomUUID } from 'node:crypto';

import {
  AdvanceOutstandingDtoSchema,
  AttendanceDayDtoSchema,
  AttendanceExceptionDtoSchema,
  AttendancePeriodDtoSchema,
  ErrorBodySchema,
  LeaveOverviewDtoSchema,
  LeaveTeamCalendarDtoSchema,
  PerformanceReviewListItemDtoSchema,
  TravelAdvanceDtoSchema,
} from '@bos/contracts';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';

import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

vi.setConfig({ hookTimeout: 300_000, testTimeout: 60_000 });

const e2e = inject('e2e');
let app: TestApp;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = { zitadelOrgId: isolated.staff.zitadelOrgId };
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-people-routes');
  app = await startApp();
});

afterAll(async () => {
  await app?.close();
  await world?.close();
});

async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await app.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

function addDays(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('attendance correction and period routes', () => {
  it('X1 the routes guard and parse', async () => {
    const salesAuth = await auth('sales');

    const periods = await app.http().get('/v1/attendance/periods').set('authorization', salesAuth);
    expect(periods.status).toBe(403);
    expect(ErrorBodySchema.parse(periods.body).error.code).toBe('forbidden');

    const lock = await app
      .http()
      .post(`/v1/attendance/periods/${randomUUID()}/lock`)
      .set('authorization', salesAuth)
      .send({ expectedVersion: 1 });
    expect(lock.status).toBe(403);

    const reopen = await app
      .http()
      .post(`/v1/attendance/periods/${randomUUID()}/reopen-request`)
      .set('authorization', salesAuth)
      .set('idempotency-key', randomUUID())
      .send({
        expectedVersion: 1,
        scope: 'period_and_register',
        reason: 'Wrong import',
      });
    expect(reopen.status).toBe(403);

    const missingKey = await app
      .http()
      .post(`/v1/attendance/corrections/${randomUUID()}/submit`)
      .set('authorization', salesAuth)
      .send({ expectedVersion: 1 });
    expect(missingKey.status).toBe(400);

    const badId = await app
      .http()
      .get('/v1/attendance/corrections/not-a-uuid')
      .set('authorization', salesAuth);
    expect(badId.status).toBe(400);

    const founderAuth = await auth('founder');
    const ensured = await app
      .http()
      .post('/v1/attendance/periods/ensure')
      .set('authorization', founderAuth)
      .send({ bsYear: 2082 });
    expect(ensured.status).toBe(200);
    expect(z.array(AttendancePeriodDtoSchema).parse(ensured.body)).toHaveLength(12);

    const listed = await app
      .http()
      .get('/v1/attendance/periods?bsYear=2082')
      .set('authorization', founderAuth);
    expect(listed.status).toBe(200);
    expect(z.array(AttendancePeriodDtoSchema).parse(listed.body)).toHaveLength(12);
  });
});

describe('P7 H20 attendance routes', () => {
  it('X1 routes exist and enforce attendance permissions', async () => {
    const today = kathmanduDateString(new Date());
    const from = addDays(today, -6);
    const founder = await auth('founder');
    const sales = await auth('sales');

    const list = await app
      .http()
      .get(`/v1/attendance/days?from=${from}&to=${today}`)
      .set('authorization', sales);
    expect(list.status, show(list)).toBe(200);
    expect(list.headers['x-total-count']).toBeDefined();
    expect(AttendanceDayDtoSchema.array().safeParse(list.body).success).toBe(true);

    const queued = await app
      .http()
      .post('/v1/attendance/recalculate')
      .set('authorization', founder)
      .send({ from, to: today });
    expect(queued.status, show(queued)).toBe(200);
    expect(queued.body).toEqual({ queued: 0 });

    const forbidden = await app
      .http()
      .post('/v1/attendance/recalculate')
      .set('authorization', sales)
      .send({ from, to: today });
    expect(forbidden.status, show(forbidden)).toBe(403);
    expect(ErrorBodySchema.parse(forbidden.body).error.code).toBe('forbidden');

    const tooLong = await app
      .http()
      .get('/v1/attendance/days?from=2026-01-01&to=2026-12-31')
      .set('authorization', founder);
    expect(tooLong.status, show(tooLong)).toBe(400);
  });
});

describe('P7 H21 attendance exception route', () => {
  it('X1 guards the route and rejects invalid period and kind filters', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');

    const list = await app
      .http()
      .get('/v1/attendance/exceptions?period=2082-07')
      .set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(AttendanceExceptionDtoSchema.array().safeParse(list.body).success).toBe(true);

    const invalidMonth = await app
      .http()
      .get('/v1/attendance/exceptions?period=2082-13')
      .set('authorization', founder);
    expect(invalidMonth.status, show(invalidMonth)).toBe(400);
    expect(ErrorBodySchema.parse(invalidMonth.body).error.code).toBe('bad_request');

    const invalidKind = await app
      .http()
      .get('/v1/attendance/exceptions?period=2082-07&kind=other')
      .set('authorization', founder);
    expect(invalidKind.status, show(invalidKind)).toBe(400);
    expect(ErrorBodySchema.parse(invalidKind.body).error.code).toBe('bad_request');

    const forbidden = await app
      .http()
      .get('/v1/attendance/exceptions?period=2082-07')
      .set('authorization', sales);
    expect(forbidden.status, show(forbidden)).toBe(403);
    expect(ErrorBodySchema.parse(forbidden.body).error.code).toBe('forbidden');
  });
});

describe('expense handoff route', () => {
  it('X1 guards, parses and returns an empty list with a total', async () => {
    const sales = await auth('sales');
    const founder = await auth('founder');

    const forbidden = await app.http().get('/v1/expenses/handoffs').set('authorization', sales);
    expect(forbidden.status, show(forbidden)).toBe(403);

    const badFilter = await app
      .http()
      .get('/v1/expenses/handoffs?status=bogus')
      .set('authorization', founder);
    expect(badFilter.status, show(badFilter)).toBe(400);

    const empty = await app.http().get('/v1/expenses/handoffs').set('authorization', founder);
    expect(empty.status, show(empty)).toBe(200);
    expect(empty.body).toEqual([]);
    expect(empty.headers['x-total-count']).toBe('0');
  });
});

describe('leave request routes', () => {
  it('X1 guards all-view, requires submit idempotency and returns empty overview figures', async () => {
    const sales = await auth('sales');
    const all = await app.http().get('/v1/leave/requests?view=all').set('authorization', sales);
    expect(all.status).toBe(403);
    expect(ErrorBodySchema.parse(all.body).error.code).toBe('forbidden');

    const missingKey = await app
      .http()
      .post(`/v1/leave/requests/${randomUUID()}/submit`)
      .set('authorization', sales)
      .send({ expectedVersion: 1 });
    expect(missingKey.status).toBe(400);

    const badId = await app.http().get('/v1/leave/requests/not-a-uuid').set('authorization', sales);
    expect(badId.status).toBe(400);

    const overview = await app.http().get('/v1/leave/overview').set('authorization', sales);
    expect(overview.status).toBe(200);
    expect(LeaveOverviewDtoSchema.parse(overview.body)).toEqual({
      onLeaveToday: null,
      teamLeaveNext14Days: null,
    });
  });
});

describe('team leave calendar route', () => {
  it('X1 answers a valid month and checks the month query', async () => {
    const monthOfToday = bsMonthOfDay(kathmanduDateString(new Date()));
    const month = `${monthOfToday.bsYear}-${String(monthOfToday.bsMonth).padStart(2, '0')}`;
    const founder = await auth('founder');
    const sales = await auth('sales');

    const own = await app
      .http()
      .get(`/v1/leave/team-calendar?month=${month}`)
      .set('authorization', founder);
    expect(own.status, show(own)).toBe(200);
    expect(LeaveTeamCalendarDtoSchema.parse(own.body)).toMatchObject({ month });

    const invalid = await app
      .http()
      .get('/v1/leave/team-calendar?month=2083-13')
      .set('authorization', founder);
    expect(invalid.status, show(invalid)).toBe(400);
    expect(ErrorBodySchema.parse(invalid.body).error.code).toBe('bad_request');

    const missing = await app.http().get('/v1/leave/team-calendar').set('authorization', founder);
    expect(missing.status, show(missing)).toBe(400);

    const noReports = await app
      .http()
      .get(`/v1/leave/team-calendar?month=${month}`)
      .set('authorization', sales);
    expect(noReports.status, show(noReports)).toBe(200);
    expect(LeaveTeamCalendarDtoSchema.parse(noReports.body).rows).toEqual([]);
  });
});

describe('X1 performance moderation routes', () => {
  it('requires authentication, a permission, and registers each route', async () => {
    const review = '00000000-0000-4000-8000-0000000000d1';
    const unauthenticated = await app
      .http()
      .post(`/v1/performance/reviews/${review}/moderate`)
      .send({ expectedVersion: 1 });
    expect(unauthenticated.status, show(unauthenticated)).toBe(401);

    const denied = await app
      .http()
      .post(`/v1/performance/reviews/${review}/moderate`)
      .set('authorization', await auth('sales'))
      .send({ expectedVersion: 1 });
    expect(denied.status, show(denied)).toBe(403);

    const founder = await auth('founder');
    const cases = [
      ['moderate', { expectedVersion: 1 }],
      ['release', { expectedVersion: 1 }],
      ['acknowledge', { expectedVersion: 1, disagrees: false }],
      ['finalise', { expectedVersion: 1 }],
      ['addendum', { answers: {}, note: 'x' }],
    ] as const;
    for (const [action, body] of cases) {
      const response = await app
        .http()
        .post(`/v1/performance/reviews/${review}/${action}`)
        .set('authorization', founder)
        .send(body);
      expect(response.status, `${action}: ${show(response)}`).toBe(404);
    }
  });
});

describe('performance review routes in the real app', () => {
  it('X1 the review routes exist and are guarded', async () => {
    const founder = await auth('founder');
    const list = await app.http().get('/v1/performance/reviews').set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(PerformanceReviewListItemDtoSchema.array().parse(list.body)).toEqual(expect.any(Array));

    const anonymous = await app.http().get('/v1/performance/reviews');
    expect(anonymous.status, show(anonymous)).toBe(401);

    const noRole = `Bearer ${await app.token(staff, {
      userId: world.personas.founder.sub,
      roles: [],
    })}`;
    const forbidden = await app.http().get('/v1/performance/reviews').set('authorization', noRole);
    expect(forbidden.status, show(forbidden)).toBe(403);
  });

  it('X2 an unknown review answers 404 and a bad kind 400', async () => {
    const founder = await auth('founder');
    const unknownId = randomUUID();
    const missing = await app
      .http()
      .get(`/v1/performance/reviews/${unknownId}`)
      .set('authorization', founder);
    expect(missing.status, show(missing)).toBe(404);
    expect(ErrorBodySchema.parse(missing.body).error.code).toBe('not_found');

    const badKind = await app
      .http()
      .put(`/v1/performance/reviews/${unknownId}/parts/other`)
      .set('authorization', founder)
      .send({ answers: {} });
    expect(badKind.status, show(badKind)).toBe(400);
    expect(ErrorBodySchema.parse(badKind.body).error.code).toBe('bad_request');
  });
});

describe('travel advance routes', () => {
  it('X1 lists advances, returns aging and checks route permissions', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');
    const list = await app
      .http()
      .get('/v1/expenses/advances?view=all')
      .set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(list.headers['x-total-count']).toBeDefined();
    expect(() => TravelAdvanceDtoSchema.array().parse(list.body)).not.toThrow();

    const outstanding = await app
      .http()
      .get('/v1/expenses/advances/outstanding')
      .set('authorization', founder);
    expect(outstanding.status, show(outstanding)).toBe(200);
    expect(() => AdvanceOutstandingDtoSchema.parse(outstanding.body)).not.toThrow();

    const forbiddenReport = await app
      .http()
      .get('/v1/expenses/advances/outstanding')
      .set('authorization', sales);
    expect(forbiddenReport.status, show(forbiddenReport)).toBe(403);

    const forbiddenRecovery = await app
      .http()
      .post(`/v1/expenses/advances/${randomUUID()}/send-to-recovery`)
      .set('authorization', sales)
      .send({ expectedVersion: 1, reason: 'Testing the route grant' });
    expect(forbiddenRecovery.status, show(forbiddenRecovery)).toBe(403);

    const noKey = await app
      .http()
      .post(`/v1/expenses/advances/${randomUUID()}/submit`)
      .set('authorization', founder)
      .send({ expectedVersion: 1 });
    expect(noKey.status, show(noKey)).toBe(400);
  });
});
