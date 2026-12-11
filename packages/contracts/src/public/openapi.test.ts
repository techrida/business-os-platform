// The public API document (unit X-S10): the route-list constants, the OpenAPI 3.1 frame and the operation
// shape built from the list. Run with: pnpm --filter @bos/contracts test
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ErrorBodySchema } from '../error.js';
import { buildOpenApiDocument, openApiDocumentText } from './openapi.js';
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

const strip = (schema: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...schema };
  delete out.$schema;
  return out;
};

const json = (schema: z.ZodType, io: 'input' | 'output') =>
  strip(z.toJSONSchema(schema, { io }) as Record<string, unknown>);

const IDEMPOTENCY_DESCRIPTION =
  'Your own unique key for this request, 1 to 200 printable characters. Repeating the request with the same key and body returns the first answer; the same key with another body is refused with 422.';

describe('the public route list', () => {
  it('R1: the public route list is empty, version 1.0.0, deprecation 180 days', () => {
    expect(PUBLIC_API_ROUTES).toHaveLength(0);
    expect(PUBLIC_API_VERSION).toBe('1.0.0');
    expect(PUBLIC_API_DEPRECATION_DAYS).toBe(180);
  });
});

describe('buildOpenApiDocument', () => {
  it('O1: an empty list gives the frame of an OpenAPI 3.1 document', () => {
    const doc = buildOpenApiDocument([]);
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toBe('Business OS public API');
    expect(doc.info.version).toBe('1.0.0');
    expect(doc.paths).toEqual({});
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.components.securitySchemes.bearerAuth).toEqual({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
    expect(doc.components.schemas.ErrorBody).toEqual(json(ErrorBodySchema, 'output'));
  });

  it('O2: a POST route lists its body, its answer, the Idempotency-Key header and the write errors', () => {
    const doc = buildOpenApiDocument([post]);
    const operation = doc.paths['/v1/public/things']?.post;
    expect(operation).toBeDefined();
    expect(operation?.operationId).toBe('postV1PublicThings');
    expect(operation?.summary).toBe('Create a thing');
    expect(operation?.['x-permission']).toBe('crm.lead.write');
    expect(operation?.parameters).toEqual([
      {
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description: IDEMPOTENCY_DESCRIPTION,
        schema: { type: 'string', pattern: '^[\\x21-\\x7e]{1,200}$' },
      },
    ]);
    expect(operation?.requestBody).toEqual({
      required: true,
      content: { 'application/json': { schema: json(ThingBody, 'input') } },
    });
    expect(Object.keys(operation?.responses ?? {})).toEqual([
      '201',
      '400',
      '401',
      '403',
      '409',
      '422',
      '429',
    ]);
    expect(operation?.responses['201']?.content?.['application/json'].schema).toEqual(
      json(Thing, 'output'),
    );
    expect(operation).not.toHaveProperty('deprecated');
  });

  it('O3: a GET route with :id has a path parameter, no body and no write errors', () => {
    const doc = buildOpenApiDocument([get]);
    const operation = doc.paths['/v1/public/things/{id}']?.get;
    expect(operation).toBeDefined();
    expect(operation?.operationId).toBe('getV1PublicThingsId');
    expect(operation?.parameters).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        description: 'The record id.',
        schema: { type: 'string' },
      },
    ]);
    expect(operation).not.toHaveProperty('requestBody');
    expect(Object.keys(operation?.responses ?? {})).toEqual(['200', '400', '401', '403', '429']);
  });

  it('O4: every error answer points at ErrorBody and 429 carries Retry-After', () => {
    const doc = buildOpenApiDocument([post, get]);
    for (const operation of [
      doc.paths['/v1/public/things']?.post,
      doc.paths['/v1/public/things/{id}']?.get,
    ]) {
      expect(operation).toBeDefined();
      for (const [code, response] of Object.entries(operation?.responses ?? {})) {
        if (Number(code) >= 200 && Number(code) < 300) continue;
        expect(response.content?.['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorBody',
        });
      }
      expect(operation?.responses['429']?.headers?.['Retry-After']).toEqual({
        description: 'Seconds to wait before the next request.',
        schema: { type: 'integer', minimum: 1 },
      });
    }
  });

  it('O5: a deprecated route says since when and the earliest removal date', () => {
    const doc = buildOpenApiDocument([{ ...post, deprecatedSince: '2027-01-01' }]);
    const operation = doc.paths['/v1/public/things']?.post;
    expect(operation?.deprecated).toBe(true);
    expect(operation?.description).toBe(
      'Deprecated since 2027-01-01; removed no earlier than 2027-06-30.',
    );
  });

  it('O6: paths are sorted by path, then GET, POST, PATCH, DELETE', () => {
    const doc = buildOpenApiDocument([
      { ...post, path: '/v1/public/b' },
      { ...get, path: '/v1/public/a' },
      { ...post, path: '/v1/public/a' },
    ]);
    expect(Object.keys(doc.paths)).toEqual(['/v1/public/a', '/v1/public/b']);
    expect(Object.keys(doc.paths['/v1/public/a'] ?? {})).toEqual(['get', 'post']);
  });

  it('O7: a bad row is refused, naming the route', () => {
    expect(() => buildOpenApiDocument([post, post])).toThrow(
      'openapi: route POST /v1/public/things is listed twice',
    );
    expect(() => buildOpenApiDocument([{ ...get, path: '/public/x' }])).toThrow(
      'openapi: route GET /public/x must start with /v1/',
    );
    expect(() => buildOpenApiDocument([{ ...post, deprecatedSince: '2027-13-01' }])).toThrow(
      'openapi: route POST /v1/public/things has an invalid deprecatedSince 2027-13-01',
    );
    expect(() =>
      buildOpenApiDocument([{ ...post, request: z.object({ n: z.bigint() }) }]),
    ).toThrow(
      /^openapi: route POST \/v1\/public\/things has a schema JSON Schema cannot describe: /,
    );
  });

  it('O8: the text is stable 2-space JSON with a final newline and no $schema', () => {
    const first = openApiDocumentText([post, get]);
    expect(openApiDocumentText([post, get])).toBe(first);
    expect(first).toBe(`${JSON.stringify(buildOpenApiDocument([post, get]), null, 2)}\n`);
    expect(first).not.toContain('$schema');
  });

  it('O9: the document is structurally valid OpenAPI', () => {
    for (const doc of [buildOpenApiDocument(), buildOpenApiDocument([post, get])]) {
      expect(doc.openapi).toMatch(/^3\.1\.\d+$/);

      const operationIds: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) {
          for (const item of value) walk(item);
          return;
        }
        if (value === null || typeof value !== 'object') return;
        for (const [key, item] of Object.entries(value)) {
          if (key === '$ref') {
            expect(typeof item).toBe('string');
            const ref = String(item);
            expect(ref.startsWith('#/components/schemas/')).toBe(true);
            expect(Object.keys(doc.components.schemas)).toContain(
              ref.slice('#/components/schemas/'.length),
            );
          }
          walk(item);
        }
      };
      walk(doc);

      for (const [path, methods] of Object.entries(doc.paths)) {
        for (const [method, operation] of Object.entries(methods)) {
          expect(operation).toBeDefined();
          if (!operation) continue;
          operationIds.push(operation.operationId);
          const codes = Object.keys(operation.responses);
          expect(
            codes.some((code) => Number(code) >= 200 && Number(code) < 300),
            `${method.toUpperCase()} ${path} has a 2xx answer`,
          ).toBe(true);
          for (const match of path.matchAll(/\{([^}]+)\}/g)) {
            const name = match[1];
            expect(
              operation.parameters.some((p) => p.in === 'path' && p.name === name),
              `${method.toUpperCase()} ${path} lists path parameter ${name}`,
            ).toBe(true);
          }
        }
      }
      expect(new Set(operationIds).size).toBe(operationIds.length);
    }
  });
});

describe('the committed document', () => {
  it('D1: docs/openapi.json equals the generated document', () => {
    const committed = readFileSync(
      fileURLToPath(new URL('../../../../docs/openapi.json', import.meta.url)),
      'utf8',
    );
    expect(
      committed,
      'docs/openapi.json is out of date: run pnpm --filter @bos/contracts build && node tools/openapi/build.mjs',
    ).toBe(openApiDocumentText());
  });
});
