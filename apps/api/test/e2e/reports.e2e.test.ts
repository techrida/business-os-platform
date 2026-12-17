// End to end: real AppModule, real Postgres (as bos_app), real Valkey and signed tokens. Proves the reports hub
// routes are registered with their guards and the error filter passes the hub's own error code.
// Run: pnpm --filter @bos/api test:e2e test/e2e/reports.e2e.test.ts
import { ErrorBodySchema, ReportListItemSchema, ReportTileDtoSchema } from '@bos/contracts';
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

  it('the export route is wired with its guards', async () => {
    const path = '/v1/reports/pipeline/export.csv';
    const anonymous = await t.http().get(path);
    expect(anonymous.status).toBe(401);
    ErrorBodySchema.parse(anonymous.body);

    const staff = await t.token(e2e.staff, {
      userId: 'user-c04-accountant',
      roles: ['accountant'],
    });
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

  it('the tiles route is wired', async () => {
    expect((await t.http().get('/v1/report-tiles')).status).toBe(401);
    const token = await t.token(e2e.staff, { userId: 'user-report-tiles-1', roles: ['founder'] });
    const response = await t.http().get('/v1/report-tiles').set('authorization', `Bearer ${token}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const tiles = ReportTileDtoSchema.array().parse(response.body);
    expect(tiles.map((tile) => tile.key)).toContain('open_pipeline');
  });
});
