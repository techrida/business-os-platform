// Real AppModule, PostgreSQL, guards, token issuer and error filter.
// Run: pnpm --filter @bos/api test:e2e test/e2e/reports-export.e2e.test.ts
import { ErrorBodySchema } from '@bos/contracts';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { startApp, type TestApp } from './support/app';
const e2e = inject('e2e');
let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(async () => {
  await t?.close();
});
it('the export route is wired with its guards', async () => {
  const path = '/v1/reports/pipeline/export.csv';
  const anonymous = await t.http().get(path);
  expect(anonymous.status).toBe(401);
  ErrorBodySchema.parse(anonymous.body);
  const staff = await t.token(e2e.staff, { userId: 'user-c04-accountant', roles: ['accountant'] });
  const refused = await t.http().get(path).set('authorization', `Bearer ${staff}`);
  expect(refused.status).toBe(403);
  expect(ErrorBodySchema.parse(refused.body).error.code).toBe('forbidden');
  const founder = await t.token(e2e.staff, { userId: 'user-c04-founder', roles: ['founder'] });
  const ok = await t.http().get(path).set('authorization', `Bearer ${founder}`);
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  expect(ok.headers['content-type']).toMatch(/^text\/csv/);
  expect(ok.headers['content-disposition']).toContain('attachment; filename="pipeline-');
  expect(ok.headers['cache-control']).toBe('no-store');
  expect(ok.headers['x-content-type-options']).toBe('nosniff');
  const malformed = await t
    .http()
    .get('/v1/reports/pipeline/export.csv?owner=bad')
    .set('authorization', `Bearer ${founder}`);
  expect(malformed.status).toBe(400);
  expect(ErrorBodySchema.parse(malformed.body).error.code).toBe('bad_request');
  const missing = await t
    .http()
    .get('/v1/reports/nope/export.csv')
    .set('authorization', `Bearer ${founder}`);
  expect(missing.status).toBe(404);
  expect(ErrorBodySchema.parse(missing.body).error.code).toBe('report_not_found');
});
