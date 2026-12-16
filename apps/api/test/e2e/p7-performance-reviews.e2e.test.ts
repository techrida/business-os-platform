// The performance review routes over the wire (P7 unit H25, tests X1 and X2): the real AppModule registers
// the routes, and the token and route grants decide who may call them. Seeds its own tenant
// (createIsolatedStaffOrg) with the approvals personas: the founder holds performance.read, a token with no
// role holds nothing.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ErrorBodySchema, PerformanceReviewListItemDtoSchema } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';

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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-reviews-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-reviews');

  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-reviews.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-reviews-docs-link-secret-0123456789abcdef',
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

describe('performance review routes in the real app', () => {
  it('X1 the review routes exist and are guarded', async () => {
    const founder = await auth('founder');
    const list = await t.http().get('/v1/performance/reviews').set('authorization', founder);
    expect(list.status, show(list)).toBe(200);
    expect(PerformanceReviewListItemDtoSchema.array().parse(list.body)).toEqual(
      expect.any(Array),
    );
    expect(z.array(PerformanceReviewListItemDtoSchema).safeParse(list.body).success).toBe(true);

    const anonymous = await t.http().get('/v1/performance/reviews');
    expect(anonymous.status, show(anonymous)).toBe(401);

    const noRole = `Bearer ${await t.token(staff, {
      userId: world.personas.founder.sub,
      roles: [],
    })}`;
    const forbidden = await t.http().get('/v1/performance/reviews').set('authorization', noRole);
    expect(forbidden.status, show(forbidden)).toBe(403);
  });

  it('X2 an unknown review answers 404 and a bad kind 400', async () => {
    const founder = await auth('founder');
    const unknownId = randomUUID();
    const missing = await t
      .http()
      .get(`/v1/performance/reviews/${unknownId}`)
      .set('authorization', founder);
    expect(missing.status, show(missing)).toBe(404);
    expect(ErrorBodySchema.parse(missing.body).error.code).toBe('not_found');

    const badKind = await t
      .http()
      .put(`/v1/performance/reviews/${unknownId}/parts/other`)
      .set('authorization', founder)
      .send({ answers: {} });
    expect(badKind.status, show(badKind)).toBe(400);
    expect(ErrorBodySchema.parse(badKind.body).error.code).toBe('bad_request');
  });
});
