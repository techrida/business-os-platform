// End to end: real AppModule, real Postgres (as bos_app), real Valkey. `GET /v1/shell` must answer exactly what the three
// reads it replaces answer (`/v1/me`, `/v1/branding`, `/v1/settings/display`), in one authenticated call that no web
// cache keeps.
import { ErrorBodySchema, ShellResponseSchema } from '@bos/contracts';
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

describe('GET /v1/shell', () => {
  it('answers 401 without a token', async () => {
    const res = await t.http().get('/v1/shell');
    expect(res.status).toBe(401);
    const body = ErrorBodySchema.parse(res.body);
    expect(body.error.code).toBe('unauthenticated');
  });

  it('answers the bodies of /v1/me, /v1/branding and /v1/settings/display in one call, never cached', async () => {
    const token = await t.token(e2e.staff, { userId: 'user-shell-1', roles: ['founder'] });
    const get = (path: string) =>
      t
        .http()
        .get(path)
        .set('authorization', `Bearer ${token}`)
        .set('x-request-id', 'shell-e2e-0001');

    const shell = await get('/v1/shell');
    const me = await get('/v1/me');
    const branding = await get('/v1/branding');
    const display = await get('/v1/settings/display');

    for (const res of [shell, me, branding, display]) expect(res.status).toBe(200);
    const body = ShellResponseSchema.parse(shell.body);
    expect(body.me).toEqual(me.body);
    expect(body.branding).toEqual(branding.body);
    expect(body.display).toEqual(display.body);
    expect(shell.headers['cache-control']).toBe('no-store');
  });

  it('answers a customer its own me and branding and no display settings', async () => {
    const token = await t.token(e2e.customer, {
      userId: 'user-shell-customer-1',
      roles: ['customer_user'],
    });
    const res = await t.http().get('/v1/shell').set('authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = ShellResponseSchema.parse(res.body);
    expect(body.me.orgKind).toBe('customer');
    expect(body.display).toBeNull();
  });
});
