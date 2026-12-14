import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorBodySchema, LeaveOverviewDtoSchema } from '@bos/contracts';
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-leave-request-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-leave-request');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-leave-request.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: randomUUID() + randomUUID(),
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

describe('leave request routes', () => {
  it('X1 guards all-view, requires submit idempotency and returns empty overview figures', async () => {
    const sales = world.personas.sales;
    const auth = `Bearer ${await app.token(staff, { userId: sales.sub, roles: sales.tokenRoles })}`;
    const all = await app.http().get('/v1/leave/requests?view=all').set('authorization', auth);
    expect(all.status).toBe(403);
    expect(ErrorBodySchema.parse(all.body).error.code).toBe('forbidden');

    const missingKey = await app
      .http()
      .post(`/v1/leave/requests/${randomUUID()}/submit`)
      .set('authorization', auth)
      .send({ expectedVersion: 1 });
    expect(missingKey.status).toBe(400);

    const badId = await app.http().get('/v1/leave/requests/not-a-uuid').set('authorization', auth);
    expect(badId.status).toBe(400);

    const overview = await app.http().get('/v1/leave/overview').set('authorization', auth);
    expect(overview.status).toBe(200);
    expect(LeaveOverviewDtoSchema.parse(overview.body)).toEqual({
      onLeaveToday: null,
      teamLeaveNext14Days: null,
    });
  });
});
