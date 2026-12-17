import { z } from 'zod';

import { ErrorBodySchema } from '../error.js';
import {
  PUBLIC_API_DEPRECATION_DAYS,
  PUBLIC_API_ROUTES,
  PUBLIC_API_VERSION,
  type PublicApiRoute,
} from './routes.js';

export type JsonSchema = Record<string, unknown>;

export interface OpenApiParameter {
  name: string;
  in: 'path' | 'header';
  required: true;
  description: string;
  schema: JsonSchema;
}

export interface OpenApiResponse {
  description: string;
  headers?: Record<string, { description: string; schema: JsonSchema }>;
  content?: { 'application/json': { schema: JsonSchema } };
}

export interface OpenApiOperation {
  operationId: string;
  summary: string;
  description?: string;
  deprecated?: true;
  'x-permission': string;
  parameters: OpenApiParameter[];
  requestBody?: { required: true; content: { 'application/json': { schema: JsonSchema } } };
  responses: Record<string, OpenApiResponse>;
}

export interface OpenApiDocument {
  openapi: '3.1.0';
  info: { title: string; version: string; description: string };
  security: { bearerAuth: [] }[];
  paths: Record<string, Partial<Record<'get' | 'post' | 'patch' | 'delete', OpenApiOperation>>>;
  components: {
    securitySchemes: { bearerAuth: { type: 'http'; scheme: 'bearer'; bearerFormat: 'JWT' } };
    schemas: { ErrorBody: JsonSchema };
  };
}

const INFO_TITLE = 'Business OS public API';
const INFO_DESCRIPTION =
  'Routes an API client may call. Every request sends an access token as "Authorization: Bearer <token>". Every write sends an Idempotency-Key header: repeating a request with the same key and body returns the first answer. Each client has a per-minute and a per-day request limit; over it the answer is 429 with Retry-After. A deprecated route keeps working at least 180 days after its deprecation date. Policy: docs/api.md.';
const IDEMPOTENCY_DESCRIPTION =
  'Your own unique key for this request, 1 to 200 printable characters. Repeating the request with the same key and body returns the first answer; the same key with another body is refused with 422.';
const IDEMPOTENCY_PATTERN = '^[\\x21-\\x7e]{1,200}$';
const ERROR_DESCRIPTIONS = {
  '400': 'The request is not valid: a field, the body or a required header.',
  '401': 'No access token, or the token is not valid.',
  '403': 'The API client may not do this, or it was revoked or has expired.',
  '409':
    'A request with this Idempotency-Key, or with the same externalRef, is still being recorded. Retry later.',
  '422': 'This Idempotency-Key was already used with a different body.',
  '429': 'Too many requests for this API client. Wait the number of seconds in Retry-After.',
};
const RETRY_AFTER = {
  description: 'Seconds to wait before the next request.',
  schema: { type: 'integer', minimum: 1 },
};
const SUCCESS_DESCRIPTION = 'Success.';
const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'] as const;
const METHOD_SET: ReadonlySet<string> = new Set(METHODS);
const SAFE_SEGMENT = /^(?::[A-Za-z0-9_]+|[A-Za-z0-9._-]+)$/;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function toSchema(schema: z.ZodType, io: 'input' | 'output', label: string): JsonSchema {
  try {
    const out = z.toJSONSchema(schema, { io }) as JsonSchema;
    delete out.$schema;
    return out;
  } catch (error) {
    throw new Error(
      `openapi: route ${label} has a schema JSON Schema cannot describe: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The OpenAPI 3.1 document of the public API. Bad rows throw an error naming the route. */
export function buildOpenApiDocument(
  routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES,
): OpenApiDocument {
  const seen = new Set<string>();
  for (const route of routes) {
    const label = `${route.method} ${route.path}`;
    if (seen.has(label)) throw new Error(`openapi: route ${label} is listed twice`);
    seen.add(label);
    if (!METHOD_SET.has(route.method))
      throw new Error(`openapi: route ${label} has unsupported method ${String(route.method)}`);
    if (!route.path.startsWith('/v1/'))
      throw new Error(`openapi: route ${label} must start with /v1/`);
    const segments = route.path.slice('/v1/'.length).split('/');
    if (
      segments.some(
        (segment) =>
          segment === '' ||
          segment === '.' ||
          segment === '..' ||
          PROTOTYPE_KEYS.has(segment) ||
          !SAFE_SEGMENT.test(segment),
      )
    ) {
      throw new Error(`openapi: route ${label} has an invalid path ${route.path}`);
    }
    const d = route.deprecatedSince;
    if (d !== null) {
      const date = new Date(`${d}T00:00:00Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== d
      ) {
        throw new Error(`openapi: route ${label} has an invalid deprecatedSince ${d}`);
      }
    }
  }
  const sorted = [...routes].sort((a, b) =>
    a.path < b.path
      ? -1
      : a.path > b.path
        ? 1
        : METHODS.indexOf(a.method) - METHODS.indexOf(b.method),
  );
  const paths = new Map<
    string,
    Partial<Record<'get' | 'post' | 'patch' | 'delete', OpenApiOperation>>
  >();
  for (const route of sorted) {
    const label = `${route.method} ${route.path}`;
    const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const parameters: OpenApiParameter[] = [...route.path.matchAll(/:([A-Za-z0-9_]+)/g)].map(
      (match) => ({
        name: match[1]!,
        in: 'path',
        required: true,
        description: 'The record id.',
        schema: { type: 'string' },
      }),
    );
    if (route.method !== 'GET')
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description: IDEMPOTENCY_DESCRIPTION,
        schema: { type: 'string', pattern: IDEMPOTENCY_PATTERN },
      });
    const success = route.method === 'POST' ? '201' : '200';
    const responses: Record<string, OpenApiResponse> = {
      [success]: {
        description: SUCCESS_DESCRIPTION,
        content: { 'application/json': { schema: toSchema(route.response, 'output', label) } },
      },
    };
    const errors = [
      '400',
      '401',
      '403',
      ...(route.method === 'GET' ? [] : ['409', '422']),
      '429',
    ] as (keyof typeof ERROR_DESCRIPTIONS)[];
    for (const code of errors)
      responses[code] = {
        description: ERROR_DESCRIPTIONS[code],
        ...(code === '429' ? { headers: { 'Retry-After': RETRY_AFTER } } : {}),
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } } },
      };
    const operationId =
      route.method.toLowerCase() +
      route.path
        .split('/')
        .filter(Boolean)
        .map((segment) => {
          const part = segment
            .replace(/^:/, '')
            .replace(/[-_]([A-Za-z0-9]?)/g, (_, next: string) => next.toUpperCase());
          return part.charAt(0).toUpperCase() + part.slice(1);
        })
        .join('');
    const d = route.deprecatedSince;
    const until =
      d === null
        ? null
        : new Date(Date.parse(`${d}T00:00:00Z`) + PUBLIC_API_DEPRECATION_DAYS * 86_400_000)
            .toISOString()
            .slice(0, 10);
    const operation: OpenApiOperation = {
      operationId,
      summary: route.summary,
      ...(d === null
        ? {}
        : {
            description: `Deprecated since ${d}; removed no earlier than ${until}.`,
            deprecated: true as const,
          }),
      'x-permission': route.permission,
      parameters,
      ...(route.request === null
        ? {}
        : {
            requestBody: {
              required: true as const,
              content: { 'application/json': { schema: toSchema(route.request, 'input', label) } },
            },
          }),
      responses,
    };
    const pathItem = paths.get(path) ?? {};
    switch (route.method) {
      case 'GET':
        pathItem.get = operation;
        break;
      case 'POST':
        pathItem.post = operation;
        break;
      case 'PATCH':
        pathItem.patch = operation;
        break;
      case 'DELETE':
        pathItem.delete = operation;
        break;
      default:
        throw new Error(`openapi: route ${label} has unsupported method ${String(route.method)}`);
    }
    paths.set(path, pathItem);
  }
  return {
    openapi: '3.1.0',
    info: { title: INFO_TITLE, version: PUBLIC_API_VERSION, description: INFO_DESCRIPTION },
    security: [{ bearerAuth: [] }],
    paths: Object.fromEntries(paths),
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { ErrorBody: toSchema(ErrorBodySchema, 'output', 'ErrorBody') },
    },
  };
}

/** The committed format: 2-space JSON and a final newline. */
export function openApiDocumentText(routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES): string {
  return JSON.stringify(buildOpenApiDocument(routes), null, 2) + '\n';
}
