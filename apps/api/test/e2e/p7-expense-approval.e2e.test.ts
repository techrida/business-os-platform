import 'reflect-metadata';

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
let t: TestApp | undefined;
let clamd: FakeClamd | undefined;
let world: ApprovalsWorld | undefined;
let staff: { zitadelOrgId: string } | undefined;
let filesRoot = '';

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-expense-approval-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-expense-approval');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-expense-approval.test>',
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

async function auth(key: PersonaKey): Promise<string> {
  if (!world || !staff || !t) throw new Error('The e2e world is not ready.');
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

const describeError = (response: { status: number; body: unknown }) =>
  `${response.status} ${JSON.stringify(response.body)}`;

describe('expense handoff route', () => {
  it('X1 guards, parses and returns an empty list with a total', async () => {
    if (!t) throw new Error('The e2e app is not ready.');
    const sales = await auth('sales');
    const founder = await auth('founder');

    const forbidden = await t.http().get('/v1/expenses/handoffs').set('authorization', sales);
    expect(forbidden.status, describeError(forbidden)).toBe(403);

    const badFilter = await t
      .http()
      .get('/v1/expenses/handoffs?status=bogus')
      .set('authorization', founder);
    expect(badFilter.status, describeError(badFilter)).toBe(400);

    const empty = await t.http().get('/v1/expenses/handoffs').set('authorization', founder);
    expect(empty.status, describeError(empty)).toBe(200);
    expect(empty.body).toEqual([]);
    expect(empty.headers['x-total-count']).toBe('0');
  });
});
