import { buildOpenApiDocument } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startApp, type TestApp } from './support/app';

describe('public API document', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('E1 GET /v1/openapi.json answers 200 without a token', async () => {
    const response = await t.http().get('/v1/openapi.json');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual(buildOpenApiDocument());
    expect(response.body).toHaveProperty('openapi', '3.1.0');
  });
});
