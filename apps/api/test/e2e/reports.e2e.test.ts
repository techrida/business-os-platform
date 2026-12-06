// End to end: real AppModule, real Postgres (as bos_app), real Valkey and signed tokens. Proves the reports hub
// routes are registered with their guards and the error filter passes the hub's own error code.
// Run: pnpm --filter @bos/api test:e2e test/e2e/reports.e2e.test.ts
import { ErrorBodySchema, ReportListItemSchema } from '@bos/contracts';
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

describe('reports routes', () => {
  it('report routes are wired', async () => {
    const anonymous = await t.http().get('/v1/reports');
    expect(anonymous.status).toBe(401);
    expect(ErrorBodySchema.parse(anonymous.body).error.code).toBe('unauthenticated');

    const token = await t.token(e2e.staff, { userId: 'user-reports-1', roles: ['founder'] });
    const list = await t.http().get('/v1/reports').set('authorization', `Bearer ${token}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const items = ReportListItemSchema.array().parse(list.body);
    expect(items.map((i) => i.key)).toContain('pipeline');

    const unknown = await t.http().get('/v1/reports/nope').set('authorization', `Bearer ${token}`);
    expect(unknown.status).toBe(404);
    expect(ErrorBodySchema.parse(unknown.body).error.code).toBe('report_not_found');
  });
});
