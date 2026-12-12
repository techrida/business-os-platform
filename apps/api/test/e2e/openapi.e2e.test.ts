// End to end: GET /v1/openapi.json answers a client with no token (X-S10). Real AppModule, real
// Postgres, real Valkey; the document comes from @bos/contracts, never from docs/openapi.json.
import { buildOpenApiDocument, type OpenApiDocument } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startApp, type TestApp } from './support/app';

let t: TestApp;

beforeAll(async () => {
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
});

describe('GET /v1/openapi.json', () => {
  it('answers 200 without a token', async () => {
    const res = await t.http().get('/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const body = res.body as OpenApiDocument;
    expect(body).toEqual(buildOpenApiDocument());
    expect(body.openapi).toBe('3.1.0');
  });
});
