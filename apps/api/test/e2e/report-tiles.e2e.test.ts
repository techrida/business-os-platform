import { ReportTileDtoSchema } from '@bos/contracts';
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
it('the tiles route is wired', async () => {
  expect((await t.http().get('/v1/report-tiles')).status).toBe(401);
  const token = await t.token(e2e.staff, { userId: 'user-report-tiles-1', roles: ['founder'] });
  const response = await t.http().get('/v1/report-tiles').set('authorization', `Bearer ${token}`);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const tiles = ReportTileDtoSchema.array().parse(response.body);
  expect(tiles.map((t) => t.key)).toContain('open_pipeline');
});
