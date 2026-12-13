import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ErrorBodySchema } from '../error.js';
import { buildOpenApiDocument, openApiDocumentText, type JsonSchema } from './openapi.js';
import {
  PUBLIC_API_DEPRECATION_DAYS,
  PUBLIC_API_ROUTES,
  PUBLIC_API_VERSION,
  type PublicApiRoute,
} from './routes.js';

const ThingBody = z.strictObject({ name: z.string().min(1).max(50) });
const Thing = z.object({ id: z.string(), name: z.string() });
const post: PublicApiRoute = {
  method: 'POST',
  path: '/v1/public/things',
  permission: 'crm.lead.write',
  summary: 'Create a thing',
  request: ThingBody,
  response: Thing,
  deprecatedSince: null,
};
const get: PublicApiRoute = {
  method: 'GET',
  path: '/v1/public/things/:id',
  permission: 'crm.lead.read',
  summary: 'Read a thing',
  request: null,
  response: Thing,
  deprecatedSince: null,
};
const strip = (schema: JsonSchema) => {
  const out = { ...schema };
  delete out.$schema;
  return out;
};

describe('public API document', () => {
  it('R1 the public route list is empty, version 1.0.0, deprecation 180 days', () => {
    expect(PUBLIC_API_ROUTES).toHaveLength(0);
    expect(PUBLIC_API_VERSION).toBe('1.0.0');
    expect(PUBLIC_API_DEPRECATION_DAYS).toBe(180);
  });

  it('O1 an empty list gives the frame of an OpenAPI 3.1 document', () => {
    const doc = buildOpenApiDocument([]);
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject({ title: 'Business OS public API', version: '1.0.0' });
    expect(doc.paths).toEqual({});
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.components.securitySchemes.bearerAuth).toEqual({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
    expect(doc.components.schemas.ErrorBody).toEqual(
      strip(z.toJSONSchema(ErrorBodySchema, { io: 'output' })),
    );
  });

  it('O2 a POST route lists its body, its answer, the Idempotency-Key header and the write errors', () => {
    const op = buildOpenApiDocument([post]).paths[post.path]!.post!;
    expect(op.operationId).toBe('postV1PublicThings');
    expect(op.summary).toBe('Create a thing');
    expect(op['x-permission']).toBe('crm.lead.write');
    expect(op.parameters).toEqual([
      {
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description:
          'Your own unique key for this request, 1 to 200 printable characters. Repeating the request with the same key and body returns the first answer; the same key with another body is refused with 422.',
        schema: { type: 'string', pattern: '^[\\x21-\\x7e]{1,200}$' },
      },
    ]);
    const pattern = new RegExp(String(op.parameters[0]!.schema.pattern));
    expect(pattern.test('!request-1~')).toBe(true);
    for (const value of ['', 'a b', 'a\nb', 'a'.repeat(201), 'é'])
      expect(pattern.test(value)).toBe(false);
    expect(op.requestBody).toEqual({
      required: true,
      content: {
        'application/json': { schema: strip(z.toJSONSchema(ThingBody, { io: 'input' })) },
      },
    });
    expect(Object.keys(op.responses)).toEqual(['201', '400', '401', '403', '409', '422', '429']);
    expect(op.responses['201']!.content!['application/json'].schema).toEqual(
      strip(z.toJSONSchema(Thing, { io: 'output' })),
    );
    expect(op).not.toHaveProperty('deprecated');
    expect(op).not.toHaveProperty('description');
  });

  it('O3 a GET route with :id has a path parameter, no body and no write errors', () => {
    const op = buildOpenApiDocument([get]).paths['/v1/public/things/{id}']!.get!;
    expect(op.operationId).toBe('getV1PublicThingsId');
    expect(op.parameters).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        description: 'The record id.',
        schema: { type: 'string' },
      },
    ]);
    expect(op).not.toHaveProperty('requestBody');
    expect(Object.keys(op.responses)).toEqual(['200', '400', '401', '403', '429']);
  });

  it('O4 every error answer points at ErrorBody and 429 carries Retry-After', () => {
    for (const item of Object.values(buildOpenApiDocument([post, get]).paths)) {
      for (const op of Object.values(item)) {
        for (const [code, response] of Object.entries(op.responses)) {
          if (!code.startsWith('2'))
            expect(response.content!['application/json'].schema).toEqual({
              $ref: '#/components/schemas/ErrorBody',
            });
        }
        expect(op.responses['429']!.headers!['Retry-After']).toEqual({
          description: 'Seconds to wait before the next request.',
          schema: { type: 'integer', minimum: 1 },
        });
      }
    }
  });

  it('O5 a deprecated route says since when and the earliest removal date', () => {
    const op = buildOpenApiDocument([{ ...post, deprecatedSince: '2027-01-01' }]).paths[post.path]!
      .post!;
    expect(op.deprecated).toBe(true);
    expect(op.description).toBe('Deprecated since 2027-01-01; removed no earlier than 2027-06-30.');
  });

  it('O6 paths are sorted by path, then GET, POST, PATCH, DELETE', () => {
    const routes: PublicApiRoute[] = [
      { ...post, path: '/v1/public/b' },
      ...(['DELETE', 'PATCH', 'POST', 'GET'] as const).map((method) => ({
        ...post,
        method,
        path: '/v1/public/a',
      })),
    ];
    const doc = buildOpenApiDocument(routes);
    expect(Object.keys(doc.paths)).toEqual(['/v1/public/a', '/v1/public/b']);
    expect(Object.keys(doc.paths['/v1/public/a']!)).toEqual(['get', 'post', 'patch', 'delete']);
    expect(routes[0]!.path).toBe('/v1/public/b');
    for (const method of ['patch', 'delete'] as const) {
      const op = doc.paths['/v1/public/a']![method]!;
      expect(Object.keys(op.responses)).toEqual(['200', '400', '401', '403', '409', '422', '429']);
      expect(op.parameters[0]!.name).toBe('Idempotency-Key');
    }
  });

  it('O7a an unsupported HTTP method or unsafe path is refused without prototype mutation', () => {
    for (const method of ['PUT', '__proto__', 'constructor']) {
      const bad = { ...post, method } as unknown as PublicApiRoute;
      expect(() => buildOpenApiDocument([bad])).toThrow(
        `openapi: route ${method} /v1/public/things has unsupported method ${method}`,
      );
    }
    for (const path of [
      '/v1/',
      '/v1/public/',
      '/v1/public//things',
      '/v1/public/../things',
      '/v1/public/__proto__',
      '/v1/public/constructor',
      '/v1/public/things?x=1',
      '/v1/public/things#frag',
      '/v1/public/a b',
    ]) {
      expect(() => buildOpenApiDocument([{ ...get, path }])).toThrow(
        `openapi: route GET ${path} has an invalid path ${path}`,
      );
    }
    expect(Object.getPrototypeOf(buildOpenApiDocument([post, get]).paths)).toBe(Object.prototype);
  });

  it('O7 a bad row is refused, naming the route', () => {
    expect(() => buildOpenApiDocument([post, post])).toThrow(
      'openapi: route POST /v1/public/things is listed twice',
    );
    expect(() => buildOpenApiDocument([{ ...get, path: '/public/x' }])).toThrow(
      'openapi: route GET /public/x must start with /v1/',
    );
    for (const deprecatedSince of ['2027-13-01', '2027-02-29', '2027-1-01', 'bad']) {
      expect(() => buildOpenApiDocument([{ ...post, deprecatedSince }])).toThrow(
        `openapi: route POST /v1/public/things has an invalid deprecatedSince ${deprecatedSince}`,
      );
    }
    expect(() => buildOpenApiDocument([{ ...post, request: z.object({ n: z.bigint() }) }])).toThrow(
      'openapi: route POST /v1/public/things has a schema JSON Schema cannot describe: ',
    );
    expect(() => buildOpenApiDocument([{ ...get, response: z.date() }])).toThrow(
      'openapi: route GET /v1/public/things/:id has a schema JSON Schema cannot describe: ',
    );
  });

  it('O8 the text is stable 2-space JSON with a final newline and no $schema', () => {
    const first = openApiDocumentText([post, get]);
    expect(first).toBe(openApiDocumentText([post, get]));
    expect(first).toBe(JSON.stringify(buildOpenApiDocument([post, get]), null, 2) + '\n');
    expect(first).not.toContain('$schema');
  });

  it('O9 the document is structurally valid OpenAPI', () => {
    for (const doc of [buildOpenApiDocument(), buildOpenApiDocument([post, get])]) {
      const ids: string[] = [];
      expect(doc.openapi).toMatch(/^3\.1\.\d+$/);
      for (const [path, item] of Object.entries(doc.paths)) {
        for (const op of Object.values(item)) {
          ids.push(op.operationId);
          expect(Object.keys(op.responses).some((code) => /^2\d\d$/.test(code))).toBe(true);
          for (const match of path.matchAll(/\{([^}]+)\}/g)) {
            expect(op.parameters).toContainEqual(
              expect.objectContaining({ in: 'path', name: match[1], required: true }),
            );
          }
        }
      }
      expect(new Set(ids).size).toBe(ids.length);
      const walk = (value: unknown): void => {
        if (value === null || typeof value !== 'object') return;
        for (const [key, child] of Object.entries(value)) {
          if (key === '$ref') {
            expect(child).toMatch(/^#\/components\/schemas\//);
            expect(doc.components.schemas).toHaveProperty(
              String(child).slice('#/components/schemas/'.length),
            );
          } else walk(child);
        }
      };
      walk(doc);
    }
  });

  it('uses input schemas for transforms and output schemas for responses', () => {
    const transform = z
      .string()
      .transform((value) => value.length)
      .pipe(z.number());
    const op = buildOpenApiDocument([
      {
        ...post,
        request: z.object({ name: transform }),
        response: z.object({ length: transform }),
      },
    ]).paths[post.path]!.post!;
    expect(op.requestBody!.content['application/json'].schema).toEqual(
      strip(z.toJSONSchema(z.object({ name: transform }), { io: 'input' })),
    );
    expect(op.responses['201']!.content!['application/json'].schema).toEqual(
      strip(z.toJSONSchema(z.object({ length: transform }), { io: 'output' })),
    );
  });

  it('builds operation ids for hyphenated and underscored segments', () => {
    const op = buildOpenApiDocument([{ ...get, path: '/v1/public/some-things/:record_id' }]).paths[
      '/v1/public/some-things/{record_id}'
    ]!.get!;
    expect(op.operationId).toBe('getV1PublicSomeThingsRecordId');
  });
  it('D1 docs/openapi.json equals the generated document', () => {
    const current = readFileSync(
      fileURLToPath(new URL('../../../../docs/openapi.json', import.meta.url)),
      'utf8',
    );
    expect(
      current,
      'docs/openapi.json is out of date: run pnpm --filter @bos/contracts build && node tools/openapi/build.mjs',
    ).toBe(openApiDocumentText());
  });
});
