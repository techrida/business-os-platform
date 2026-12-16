import { AttendanceExceptionDtoSchema, ErrorBodySchema } from '@bos/contracts';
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
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-attendance-exceptions');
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

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('P7 H21 attendance exception route', () => {
  it('X1 guards the route and rejects invalid period and kind filters', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');

    const list = await t
      .http()
      .get('/v1/attendance/exceptions?period=2082-07')
      .set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(AttendanceExceptionDtoSchema.array().safeParse(list.body).success).toBe(true);

    const invalidMonth = await t
      .http()
      .get('/v1/attendance/exceptions?period=2082-13')
      .set('authorization', founder);
    expect(invalidMonth.status, show(invalidMonth)).toBe(400);
    expect(ErrorBodySchema.parse(invalidMonth.body).error.code).toBe('bad_request');

    const invalidKind = await t
      .http()
      .get('/v1/attendance/exceptions?period=2082-07&kind=other')
      .set('authorization', founder);
    expect(invalidKind.status, show(invalidKind)).toBe(400);
    expect(ErrorBodySchema.parse(invalidKind.body).error.code).toBe('bad_request');

    const forbidden = await t
      .http()
      .get('/v1/attendance/exceptions?period=2082-07')
      .set('authorization', sales);
    expect(forbidden.status, show(forbidden)).toBe(403);
    expect(ErrorBodySchema.parse(forbidden.body).error.code).toBe('forbidden');
  });
});
