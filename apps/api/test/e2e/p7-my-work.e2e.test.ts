// The work summary over the wire (P7 unit H10, test X1): the real AppModule boots WorkSummaryModule with the tasks
// and timesheets tiles and the team block, and the route answers a staff token. Seeds its own tenant
// (createIsolatedStaffOrg) with the approvals personas; none of them has an employee record, so `team` is null.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { WorkSummaryDtoSchema } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
} from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-my-work-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-my-work');

  // AppModule reads these when it is imported. No worker is started.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-my-work.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'an-integration-test-secret-of-32-plus-chars',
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

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('work summary in the real app', () => {
  it('X1 the work summary answers a staff token and refuses none', async () => {
    const anonymous = await t.http().get('/v1/me/work-summary');
    expect(anonymous.status, show(anonymous)).toBe(401);

    const persona = world.personas.sales;
    const token = await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles });
    const res = await t.http().get('/v1/me/work-summary').set('authorization', `Bearer ${token}`);
    expect(res.status, show(res)).toBe(200);
    const body = WorkSummaryDtoSchema.parse(res.body);
    expect(body.team).toBeNull();
  });
});
