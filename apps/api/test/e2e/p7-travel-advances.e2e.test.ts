// H16 travel advance routes against the real app and seeded role grants.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AdvanceOutstandingDtoSchema, TravelAdvanceDtoSchema } from '@bos/contracts';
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-travel-advances-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-travel-advances');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-travel-advances.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-travel-advances-docs-link-secret',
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
  return `Bearer ${await t.token(staff, {
    userId: world.personas[key].sub,
    roles: world.personas[key].tokenRoles,
  })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('travel advance routes', () => {
  it('X1 lists advances, returns aging and checks route permissions', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');
    const list = await t.http().get('/v1/expenses/advances?view=all').set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(list.headers['x-total-count']).toBeDefined();
    expect(() => TravelAdvanceDtoSchema.array().parse(list.body)).not.toThrow();

    const outstanding = await t
      .http()
      .get('/v1/expenses/advances/outstanding')
      .set('authorization', founder);
    expect(outstanding.status, show(outstanding)).toBe(200);
    expect(() => AdvanceOutstandingDtoSchema.parse(outstanding.body)).not.toThrow();

    const forbiddenReport = await t
      .http()
      .get('/v1/expenses/advances/outstanding')
      .set('authorization', sales);
    expect(forbiddenReport.status, show(forbiddenReport)).toBe(403);

    const forbiddenRecovery = await t
      .http()
      .post(`/v1/expenses/advances/${randomUUID()}/send-to-recovery`)
      .set('authorization', sales)
      .send({ expectedVersion: 1, reason: 'Testing the route grant' });
    expect(forbiddenRecovery.status, show(forbiddenRecovery)).toBe(403);

    const noKey = await t
      .http()
      .post(`/v1/expenses/advances/${randomUUID()}/submit`)
      .set('authorization', founder)
      .send({ expectedVersion: 1 });
    expect(noKey.status, show(noKey)).toBe(400);
  });
});
