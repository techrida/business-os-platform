// End to end: real AppModule, real Postgres (as bos_app), real Valkey and signed tokens. Proves the tile route is
// registered with its guard and its body is the tile contract.
// Run: pnpm --filter @bos/api test:e2e test/e2e/report-tiles.e2e.test.ts
import { ReportTileDtoSchema } from '@bos/contracts';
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

describe('report tiles route', () => {
  it('the tiles route is wired', async () => {
    const anonymous = await t.http().get('/v1/report-tiles');
    expect(anonymous.status).toBe(401);

    const token = await t.token(e2e.staff, { userId: 'user-report-tiles-1', roles: ['founder'] });
    const tiles = await t.http().get('/v1/report-tiles').set('authorization', `Bearer ${token}`);
    expect(tiles.status, JSON.stringify(tiles.body)).toBe(200);
    ReportTileDtoSchema.array().parse(tiles.body);
  });
});
