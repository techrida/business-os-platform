// End to end: real AppModule, real Postgres (as bos_app), real Valkey. The comment routes (unit C01, US-113) exist in
// the real app with their guards: no token 401, a portal caller 403, a record out of reach 404, and an unregistered
// subject type 400, each as the standard error body. The eight record modules register their subjects at boot.
import { randomUUID } from 'node:crypto';

import { ErrorBodySchema } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startApp, type TestApp } from './support/app';

const e2e = inject('e2e');

let t: TestApp;

beforeAll(async () => {
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
});

const listPath = (subjectType: string) =>
  `/v1/comments?subjectType=${subjectType}&subjectId=${randomUUID()}`;

describe('comment routes', () => {
  it('the comment routes are wired with their guards', async () => {
    const anonymous = await t.http().get(listPath('lead'));
    expect(anonymous.status).toBe(401);
    expect(ErrorBodySchema.parse(anonymous.body).error.code).toBe('unauthenticated');

    const portal = await t.token(e2e.customer, {
      userId: 'user-comments-customer-1',
      roles: ['customer_user'],
    });
    const refused = await t.http().get(listPath('lead')).set('authorization', `Bearer ${portal}`);
    expect(refused.status).toBe(403);
    expect(ErrorBodySchema.parse(refused.body).error.code).toBe('forbidden');

    const staff = await t.token(e2e.staff, { userId: 'user-comments-1', roles: ['founder'] });
    const missing = await t.http().get(listPath('lead')).set('authorization', `Bearer ${staff}`);
    expect(missing.status).toBe(404);
    expect(ErrorBodySchema.parse(missing.body).error.code).toBe('not_found');

    const unknown = await t.http().get(listPath('widget')).set('authorization', `Bearer ${staff}`);
    expect(unknown.status).toBe(400);
    expect(ErrorBodySchema.parse(unknown.body).error.code).toBe('unknown_comment_subject');
  });
});
