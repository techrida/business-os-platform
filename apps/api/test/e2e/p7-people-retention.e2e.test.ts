// The People retention routes over the wire (P7 unit H05): the real AppModule, guards and services on Postgres. Only
// the Founder holds people.retention.manage by default; a period is saved through the settings API and shows in the
// status. Seeds its own tenant, as p7-work-calendar.e2e.test.ts does, so a saved period touches no other suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-people-retention.e2e.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ErrorBodySchema, RetentionStatusDtoSchema } from '@bos/contracts';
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-people-retention-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-people-retention');
  // AppModule reads these when it is imported; nothing here sends mail or scans a file.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-people-retention.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-people-retention-docs-link-secret-0123456',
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

describe('people retention routes', () => {
  it('X1 retention status needs a token and the retention grant', async () => {
    const anonymous = await t.http().get('/v1/people/retention/status');
    expect(anonymous.status, show(anonymous)).toBe(401);

    const sales = await t
      .http()
      .get('/v1/people/retention/status')
      .set('authorization', await auth('sales'));
    expect(sales.status, show(sales)).toBe(403);
    expect(ErrorBodySchema.parse(sales.body).error.code).toBe('forbidden');

    const founder = await t
      .http()
      .get('/v1/people/retention/status')
      .set('authorization', await auth('founder'));
    expect(founder.status, show(founder)).toBe(200);
    expect(RetentionStatusDtoSchema.parse(founder.body).classes).toHaveLength(6);

    const runs = await t
      .http()
      .get('/v1/people/retention/runs')
      .set('authorization', await auth('founder'));
    expect(runs.status, show(runs)).toBe(200);
    expect(runs.headers['x-total-count']).toBe('0');
  });

  it('X2 the Founder saves a period through the settings API and the status shows it', async () => {
    const founder = await auth('founder');
    const saved = await t
      .http()
      .put('/v1/admin/settings/people.retention.raw_punches')
      .set('authorization', founder)
      .send({ value: 12, expectedVersion: null });
    expect(saved.status, show(saved)).toBe(200);

    const status = await t.http().get('/v1/people/retention/status').set('authorization', founder);
    expect(status.status, show(status)).toBe(200);
    const punches = RetentionStatusDtoSchema.parse(status.body).classes.find(
      (c) => c.dataClass === 'raw_punches',
    );
    expect(punches).toMatchObject({ months: 12, version: 1 });

    const cleared = await t
      .http()
      .put('/v1/admin/settings/people.retention.raw_punches')
      .set('authorization', founder)
      .send({ value: null, expectedVersion: 1 });
    expect(cleared.status, show(cleared)).toBe(200);
  });
});
