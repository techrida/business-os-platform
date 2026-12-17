import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import { startWorker, type TestWorker } from './support/worker';
import { WHO_SEES_WHAT } from './support/people-privacy-table';
import {
  buildPeoplePrivacyWorld,
  seedPeoplePrivacyUsers,
  type PeoplePrivacyWorld,
  type SeededPeoplePrivacyUsers,
} from './support/people-privacy-world';

const e2e = inject('e2e');
vi.setConfig({ hookTimeout: 300_000, testTimeout: 300_000 });

let t: TestApp;
let worker: TestWorker;
let clamd: FakeClamd;
let seeded: SeededPeoplePrivacyUsers;
let world: PeoplePrivacyWorld;
let filesRoot = '';

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-people-privacy-'));
  seeded = await seedPeoplePrivacyUsers(e2e);
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-people-privacy.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-people-privacy-docs-link-secret-0123456789',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  t = await startApp();
  world = await buildPeoplePrivacyWorld(t, seeded);
  worker = await startWorker();
}, 300_000);

afterAll(async () => {
  await worker?.close();
  await t?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
}, 300_000);

describe('H27 X1 Who sees what', () => {
  it.each(
    WHO_SEES_WHAT.flatMap((row) =>
      Object.entries(row.expect).map(([viewer, expected]) => ({ row, viewer, expected })),
    ),
  )('$row.data for $viewer', async ({ row, viewer, expected }) => {
    const actual = await row.probe(world, viewer as keyof typeof row.expect);
    expect(actual, `${row.data} / ${viewer}`).toBe(expected);
  });
});
