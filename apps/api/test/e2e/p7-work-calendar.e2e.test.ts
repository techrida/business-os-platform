// The work calendar routes over the wire (P7 unit H09): the real AppModule, guards and services on Postgres. A holiday
// is added, its BS year published and a week counted as the Founder; Sales reads but cannot manage.
// Seeds its own tenant, as step-up.e2e.test.ts does, so the published year touches no other suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-work-calendar.e2e.test.ts
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CalendarDayDtoSchema,
  ErrorBodySchema,
  HolidayDtoSchema,
  HolidayYearDtoSchema,
  WorkingDaysDtoSchema,
} from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-work-calendar-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-work-calendar');
  // AppModule reads these when it is imported; nothing here sends mail or scans a file.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-work-calendar.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-work-calendar-docs-link-secret-0123456789ab',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

const holiday = {
  holidayDate: '2026-12-08',
  name: 'E2E Holiday',
  kind: 'public',
  audience: 'all',
  halfDay: false,
};

describe('work calendar routes', () => {
  it('the routes exist: add, publish, count', async () => {
    const founder = await auth('founder');
    const created = await t
      .http()
      .post('/v1/work-calendar/holidays')
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send(holiday);
    expect(created.status, show(created)).toBe(201);
    expect(HolidayDtoSchema.parse(created.body).bsYear).toBe(2083);

    const published = await t
      .http()
      .post('/v1/work-calendar/years/publish')
      .set('authorization', founder)
      .send({ bsYear: 2083 });
    expect(published.status, show(published)).toBe(200);
    expect(HolidayYearDtoSchema.parse(published.body)).toMatchObject({
      status: 'published',
      revision: 1,
    });

    const counted = await t
      .http()
      .get('/v1/work-calendar/working-days?from=2026-12-06&to=2026-12-12')
      .set('authorization', founder);
    expect(counted.status, show(counted)).toBe(200);
    expect(WorkingDaysDtoSchema.parse(counted.body)).toMatchObject({
      days: '5.00',
      unpublishedBsYears: [],
    });
  });
  it('reading is open to staff; managing needs calendar.manage', async () => {
    const sales = await auth('sales');
    const read = await t
      .http()
      .get('/v1/work-calendar/days?from=2026-12-06&to=2026-12-12')
      .set('authorization', sales);
    expect(read.status, show(read)).toBe(200);
    expect(() => CalendarDayDtoSchema.array().parse(read.body)).not.toThrow();

    const write = await t
      .http()
      .post('/v1/work-calendar/holidays')
      .set('authorization', sales)
      .set('idempotency-key', randomUUID())
      .send({ ...holiday, holidayDate: '2026-12-09' });
    expect(write.status, show(write)).toBe(403);
    expect(ErrorBodySchema.parse(write.body).error.code).toBe('forbidden');

    const anonymous = await t.http().get('/v1/work-calendar/days?from=2026-12-06&to=2026-12-12');
    expect(anonymous.status, show(anonymous)).toBe(401);
  });
});
