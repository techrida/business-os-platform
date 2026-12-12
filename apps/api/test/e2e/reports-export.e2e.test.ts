// End to end: real AppModule, real Postgres (as bos_app), real Valkey and signed tokens. Proves the CSV
// export route is registered with its guards: no token 401, a role without `reports.export` 403, a founder
// 200 as an attachment, and an unknown key 404 with the hub's own error code.
// Run: pnpm --filter @bos/api test:e2e test/e2e/reports-export.e2e.test.ts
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

describe('reports CSV export', () => {
  it('the export route is wired with its guards', async () => {
    const path = '/v1/reports/pipeline/export.csv';

    const anonymous = await t.http().get(path);
    expect(anonymous.status).toBe(401);

    const accountant = await t.token(e2e.staff, {
      userId: 'user-reports-export-accountant',
      roles: ['accountant'],
    });
    const refused = await t.http().get(path).set('authorization', `Bearer ${accountant}`);
    expect(refused.status).toBe(403);
    expect(ErrorBodySchema.parse(refused.body).error.code).toBe('forbidden');

    const founder = await t.token(e2e.staff, {
      userId: 'user-reports-export-founder',
      roles: ['founder'],
    });
    const exported = await t.http().get(path).set('authorization', `Bearer ${founder}`);
    expect(exported.status, JSON.stringify(exported.body)).toBe(200);
    expect(exported.headers['content-type']).toMatch(/^text\/csv/);
    expect(exported.headers['content-disposition']).toContain('attachment; filename="pipeline-');

    const unknown = await t
      .http()
      .get('/v1/reports/nope/export.csv')
      .set('authorization', `Bearer ${founder}`);
    expect(unknown.status).toBe(404);
    expect(ErrorBodySchema.parse(unknown.body).error.code).toBe('report_not_found');
  });
});
