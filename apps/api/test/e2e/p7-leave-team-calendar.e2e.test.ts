import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ErrorBodySchema, LeaveTeamCalendarDtoSchema } from '@bos/contracts';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
} from './support/fixtures';

const e2e = inject('e2e');
let app: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-team-leave-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-team-leave');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-team-leave.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-team-leave-docs-link-secret-0123456789ab',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  app = await startApp();
});

afterAll(async () => {
  await app?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

async function auth(key: 'founder' | 'sales'): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await app.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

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

    const missing = await app
      .http()
      .get('/v1/leave/team-calendar')
      .set('authorization', founder);
    expect(missing.status, show(missing)).toBe(400);

    const noReports = await app
      .http()
      .get(`/v1/leave/team-calendar?month=${month}`)
      .set('authorization', sales);
    expect(noReports.status, show(noReports)).toBe(200);
    expect(LeaveTeamCalendarDtoSchema.parse(noReports.body).rows).toEqual([]);
  });
});
