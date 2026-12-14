import { AttendanceDayDtoSchema, ErrorBodySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');
let t: TestApp;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = { zitadelOrgId: isolated.staff.zitadelOrgId };
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-attendance-days');
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
  await world?.close();
});

const persona = (key: PersonaKey) => world.personas[key];
async function auth(key: PersonaKey): Promise<string> {
  return `Bearer ${await t.token(staff, {
    userId: persona(key).sub,
    roles: persona(key).tokenRoles,
  })}`;
}

function addDays(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('P7 H20 attendance routes', () => {
  it('X1 routes exist and enforce attendance permissions', async () => {
    const today = kathmanduDateString(new Date());
    const from = addDays(today, -6);
    const founder = await auth('founder');
    const sales = await auth('sales');

    const list = await t
      .http()
      .get(`/v1/attendance/days?from=${from}&to=${today}`)
      .set('authorization', sales);
    expect(list.status, show(list)).toBe(200);
    expect(list.headers['x-total-count']).toBeDefined();
    expect(AttendanceDayDtoSchema.array().safeParse(list.body).success).toBe(true);

    const queued = await t
      .http()
      .post('/v1/attendance/recalculate')
      .set('authorization', founder)
      .send({ from, to: today });
    expect(queued.status, show(queued)).toBe(200);
    expect(queued.body).toEqual({ queued: 0 });

    const forbidden = await t
      .http()
      .post('/v1/attendance/recalculate')
      .set('authorization', sales)
      .send({ from, to: today });
    expect(forbidden.status, show(forbidden)).toBe(403);
    expect(ErrorBodySchema.parse(forbidden.body).error.code).toBe('forbidden');

    const tooLong = await t
      .http()
      .get('/v1/attendance/days?from=2026-01-01&to=2026-12-31')
      .set('authorization', founder);
    expect(tooLong.status, show(tooLong)).toBe(400);
  });
});
