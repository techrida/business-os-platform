import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AttendancePeriodDtoSchema, ErrorBodySchema } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
} from './support/fixtures';

vi.setConfig({ hookTimeout: 300_000, testTimeout: 60_000 });

const e2e = inject('e2e');
let app: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-attendance-corrections-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-attendance-corrections');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-attendance-corrections.test>',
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

describe('attendance correction and period routes', () => {
  it('X1 the routes guard and parse', async () => {
    const sales = world.personas.sales;
    const salesAuth = `Bearer ${await app.token(staff, { userId: sales.sub, roles: sales.tokenRoles })}`;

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

    const founder = world.personas.founder;
    const founderAuth = `Bearer ${await app.token(staff, { userId: founder.sub, roles: founder.tokenRoles })}`;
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
