// The performance template and cycle routes over the wire (P7 unit H24, tests X1 and X2): the real AppModule
// registers the routes, and the token and route grants decide who may call them. Seeds its own tenant
// (createIsolatedStaffOrg) with the approvals personas: the founder holds performance.manage, sales does not.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  EmployeeDtoSchema,
  ErrorBodySchema,
  PerformanceCycleDetailDtoSchema,
  PerformanceCycleDtoSchema,
  PerformanceTemplateDtoSchema,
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

const SPEC = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-performance-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-performance');

  // AppModule reads these when it is imported. No worker is started.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-performance.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-performance-docs-link-secret-0123456789',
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

/** A new employee with no login, created by the founder (the H02 e2e helper). */
async function createEmployee(founder: string): Promise<string> {
  const res = await t
    .http()
    .post('/v1/employees')
    .set('authorization', founder)
    .set('idempotency-key', randomUUID())
    .send({
      employeeNo: `PF-${randomUUID().slice(0, 6)}`,
      legalName: 'Anita Review',
      employmentType: 'permanent',
    });
  expect(res.status, show(res)).toBe(201);
  return EmployeeDtoSchema.parse(res.body).id;
}

describe('performance routes in the real app', () => {
  it('X1 publish a template and open a cycle over HTTP', async () => {
    const founder = await auth('founder');
    const employeeId = await createEmployee(founder);

    const created = await t
      .http()
      .post('/v1/performance/templates')
      .set('authorization', founder)
      .send({ name: `E2E ${randomUUID().slice(0, 8)}`, spec: SPEC });
    expect(created.status, show(created)).toBe(201);
    const template = PerformanceTemplateDtoSchema.parse(created.body);
    const versionId = template.versions[0]!.id;

    const published = await t
      .http()
      .post(`/v1/performance/templates/${template.id}/versions/${versionId}/publish`)
      .set('authorization', founder)
      .send({ expectedVersion: 1 });
    expect(published.status, show(published)).toBe(200);
    expect(PerformanceTemplateDtoSchema.parse(published.body).versions[0]!.status).toBe(
      'published',
    );

    const cycleRes = await t
      .http()
      .post('/v1/performance/cycles')
      .set('authorization', founder)
      .send({
        name: 'E2E cycle',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        templateVersionId: versionId,
      });
    expect(cycleRes.status, show(cycleRes)).toBe(201);
    const cycle = PerformanceCycleDtoSchema.parse(cycleRes.body);
    expect(cycle.status).toBe('draft');

    const participants = await t
      .http()
      .put(`/v1/performance/cycles/${cycle.id}/participants`)
      .set('authorization', founder)
      .send({ expectedVersion: 1, employeeIds: [employeeId] });
    expect(participants.status, show(participants)).toBe(200);
    expect(PerformanceCycleDetailDtoSchema.parse(participants.body).participantList).toHaveLength(
      1,
    );

    const opened = await t
      .http()
      .post(`/v1/performance/cycles/${cycle.id}/open`)
      .set('authorization', founder)
      .send({ expectedVersion: 2 });
    expect(opened.status, show(opened)).toBe(200);
    expect(PerformanceCycleDtoSchema.parse(opened.body).status).toBe('self_review');

    const detail = await t
      .http()
      .get(`/v1/performance/cycles/${cycle.id}`)
      .set('authorization', founder);
    expect(detail.status, show(detail)).toBe(200);
    expect(PerformanceCycleDetailDtoSchema.parse(detail.body).reviews).toHaveLength(1);
  });

  it('X2 only performance.manage reaches the routes', async () => {
    const sales = await auth('sales');
    for (const req of [
      t.http().get('/v1/performance/templates').set('authorization', sales),
      t.http().post('/v1/performance/cycles').set('authorization', sales).send({}),
    ]) {
      const res = await req;
      expect(res.status, show(res)).toBe(403);
      expect(ErrorBodySchema.parse(res.body).error.code).toBe('forbidden');
    }
    const anonymous = await t.http().get('/v1/performance/templates');
    expect(anonymous.status, show(anonymous)).toBe(401);
  });
});
