import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
let filesRoot = '';

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-performance-moderation-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-performance-moderation');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-performance-moderation.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-performance-moderation-docs-link-secret-0123456789abcdef',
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

const auth = async (key: PersonaKey): Promise<string> => {
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, {
    userId: persona.sub,
    roles: persona.tokenRoles,
  })}`;
};

const review = '00000000-0000-4000-8000-0000000000d1';
const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('X1 performance moderation routes', () => {
  it('requires authentication, a permission, and registers each route', async () => {
    const unauthenticated = await t
      .http()
      .post(`/v1/performance/reviews/${review}/moderate`)
      .send({ expectedVersion: 1 });
    expect(unauthenticated.status, show(unauthenticated)).toBe(401);

    const denied = await t
      .http()
      .post(`/v1/performance/reviews/${review}/moderate`)
      .set('authorization', await auth('sales'))
      .send({ expectedVersion: 1 });
    expect(denied.status, show(denied)).toBe(403);

    const founder = await auth('founder');
    const cases = [
      ['moderate', { expectedVersion: 1 }],
      ['release', { expectedVersion: 1 }],
      ['acknowledge', { expectedVersion: 1, disagrees: false }],
      ['finalise', { expectedVersion: 1 }],
      ['addendum', { answers: {}, note: 'x' }],
    ] as const;
    for (const [action, body] of cases) {
      const response = await t
        .http()
        .post(`/v1/performance/reviews/${review}/${action}`)
        .set('authorization', founder)
        .send(body);
      expect(response.status, `${action}: ${show(response)}`).toBe(404);
    }
  });
});
