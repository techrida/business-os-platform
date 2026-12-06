// End to end: real AppModule, real Postgres (as bos_app), real Valkey. The global search route (unit C06) exists in
// the real app with its guards: no token 401, a portal caller 403, a one-character query 400 search_too_short, and a
// query that matches nothing 200 with no groups, each error as the standard error body.
import { ErrorBodySchema, SearchResultSchema } from '@bos/contracts';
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

describe('search route', () => {
  it('search route is wired', async () => {
    const anonymous = await t.http().get('/v1/search?q=acme');
    expect(anonymous.status).toBe(401);
    expect(ErrorBodySchema.parse(anonymous.body).error.code).toBe('unauthenticated');

    const portal = await t.token(e2e.customer, {
      userId: 'user-search-customer-1',
      roles: ['customer_user'],
    });
    const refused = await t
      .http()
      .get('/v1/search?q=acme')
      .set('authorization', `Bearer ${portal}`);
    expect(refused.status).toBe(403);
    expect(ErrorBodySchema.parse(refused.body).error.code).toBe('forbidden');

    const staff = await t.token(e2e.staff, { userId: 'user-search-1', roles: ['founder'] });
    const short = await t.http().get('/v1/search?q=a').set('authorization', `Bearer ${staff}`);
    expect(short.status).toBe(400);
    expect(ErrorBodySchema.parse(short.body).error.code).toBe('search_too_short');

    const empty = await t
      .http()
      .get('/v1/search?q=zz-no-match')
      .set('authorization', `Bearer ${staff}`);
    expect(empty.status).toBe(200);
    expect(SearchResultSchema.parse(empty.body).groups).toEqual([]);
  });
});
