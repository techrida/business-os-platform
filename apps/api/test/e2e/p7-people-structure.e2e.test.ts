// The structure routes over the wire (P7 unit H03, tests X1 and X2): the real AppModule registers the routes, and the
// token and route grants decide who may call them. Seeds its own tenant (createIsolatedStaffOrg) with the approvals
// personas: the founder holds people.structure.manage, sales holds the staff directory grant and not that one.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ErrorBodySchema,
  PeopleGapsDtoSchema,
  PositionDtoSchema,
  StructureDtoSchema,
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-structure-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-structure');

  // AppModule reads these when it is imported. No worker is started.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-structure.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-structure-docs-link-secret-0123456789ab',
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

describe('structure routes in the real app', () => {
  it('X1 the structure routes exist and refuse without a token', async () => {
    const anonymous = await t.http().get('/v1/people/structure');
    expect(anonymous.status, show(anonymous)).toBe(401);

    const res = await t
      .http()
      .get('/v1/people/structure')
      .set('authorization', await auth('sales'));
    expect(res.status, show(res)).toBe(200);
    StructureDtoSchema.parse(res.body);
  });

  it('X2 HR routes refuse a staff member without people.structure.manage', async () => {
    const sales = await auth('sales');
    const founder = await auth('founder');

    const dept = await t
      .http()
      .post('/v1/admin/departments')
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send({ name: `Structure ${randomUUID().slice(0, 6)}` });
    expect(dept.status, show(dept)).toBe(201);
    const departmentId = (dept.body as { id: string }).id;
    const body = { title: 'Site engineer', departmentId };

    for (const req of [
      t.http().get('/v1/people/gaps').set('authorization', sales),
      t
        .http()
        .post('/v1/positions')
        .set('authorization', sales)
        .set('idempotency-key', randomUUID())
        .send(body),
    ]) {
      const res = await req;
      expect(res.status, show(res)).toBe(403);
      expect(ErrorBodySchema.parse(res.body).error.code).toBe('forbidden');
    }

    const gaps = await t.http().get('/v1/people/gaps').set('authorization', founder);
    expect(gaps.status, show(gaps)).toBe(200);
    PeopleGapsDtoSchema.parse(gaps.body);

    const created = await t
      .http()
      .post('/v1/positions')
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send(body);
    expect(created.status, show(created)).toBe(201);
    expect(PositionDtoSchema.parse(created.body)).toMatchObject({
      title: 'Site engineer',
      departmentId,
    });
  });
});
