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
  '409': 'A request with this Idempotency-Key, or with the same externalRef, is still being recorded. Retry later.',
  '422': 'This Idempotency-Key was already used with a different body.',
  '429': 'Too many requests for this API client. Wait the number of seconds in Retry-After.',
} as const;
const RETRY_AFTER = {
  description: 'Seconds to wait before the next request.',
  schema: { type: 'integer', minimum: 1 },
};
const SUCCESS_DESCRIPTION = 'Success.';

const METHOD_ORDER = { GET: 0, POST: 1, PATCH: 2, DELETE: 3 } as const;

const isIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

function toSchema(schema: z.ZodType, io: 'input' | 'output', label: string): JsonSchema {
  try {
    const out = z.toJSONSchema(schema, { io }) as JsonSchema;
    delete out.$schema;
    return out;
  } catch (error) {
    throw new Error(
      `openapi: route ${label} has a schema JSON Schema cannot describe: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** The OpenAPI 3.1 document of the public API, built from the route list. Throws, naming the route, on a bad row. */
export function buildOpenApiDocument(
  routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES,
): OpenApiDocument {
  const labels = new Set<string>();
  for (const route of routes) {
    const label = `${route.method} ${route.path}`;
    if (labels.has(label)) throw new Error(`openapi: route ${label} is listed twice`);
    labels.add(label);
    if (!route.path.startsWith('/v1/')) {
      throw new Error(`openapi: route ${label} must start with /v1/`);
    }
    if (route.deprecatedSince !== null && !isIsoDate(route.deprecatedSince)) {
      throw new Error(
        `openapi: route ${label} has an invalid deprecatedSince ${route.deprecatedSince}`,
      );
    }
  }

  const sorted = [...routes].sort((a, b) =>
    a.path < b.path
      ? -1
      : a.path > b.path
        ? 1
        : METHOD_ORDER[a.method] - METHOD_ORDER[b.method],
  );

  const paths: OpenApiDocument['paths'] = {};
  for (const route of sorted) {
    const label = `${route.method} ${route.path}`;
    const openApiPath = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const pathParams = [...route.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1] ?? '');
    const operationId =
      route.method.toLowerCase() +
      openApiPath
        .split('/')
        .filter((segment) => segment.length > 0)
        .map((segment) => {
          const clean = segment.replace(/[{}]/g, '');
          return (
            clean.charAt(0).toUpperCase() +
            clean.slice(1).replace(/[-_]([A-Za-z0-9])/g, (_, next: string) => next.toUpperCase())
          );
        })
        .join('');

    const parameters: OpenApiParameter[] = pathParams.map((name) => ({
      name,
      in: 'path',
      required: true,
      description: 'The record id.',
      schema: { type: 'string' },
    }));
    if (route.method !== 'GET') {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description: IDEMPOTENCY_DESCRIPTION,
        schema: { type: 'string', pattern: IDEMPOTENCY_PATTERN },
      });
    }

    let description: string | undefined;
    let deprecated: true | undefined;
    if (route.deprecatedSince !== null) {
      const until = new Date(
        Date.parse(`${route.deprecatedSince}T00:00:00Z`) +
          PUBLIC_API_DEPRECATION_DAYS * 86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      deprecated = true;
      description = `Deprecated since ${route.deprecatedSince}; removed no earlier than ${until}.`;
    }

    const successCode = route.method === 'POST' ? '201' : '200';
    const responses: Record<string, OpenApiResponse> = {
      [successCode]: {
        description: SUCCESS_DESCRIPTION,
        content: { 'application/json': { schema: toSchema(route.response, 'output', label) } },
      },
    };
    const errorCodes =
      route.method === 'GET'
        ? (['400', '401', '403', '429'] as const)
        : (['400', '401', '403', '409', '422', '429'] as const);
    for (const code of errorCodes) {
      const response: OpenApiResponse = {
        description: ERROR_DESCRIPTIONS[code],
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } },
        },
      };
      if (code === '429') response.headers = { 'Retry-After': RETRY_AFTER };
      responses[code] = response;
    }

    const operation: OpenApiOperation = {
      operationId,
      summary: route.summary,
      ...(description !== undefined ? { description } : {}),
      ...(deprecated !== undefined ? { deprecated } : {}),
      'x-permission': route.permission,
      parameters,
      ...(route.request !== null
        ? {
            requestBody: {
              required: true as const,
              content: { 'application/json': { schema: toSchema(route.request, 'input', label) } },
            },
          }
        : {}),
      responses,
    };

    const bucket = paths[openApiPath] ?? {};
    bucket[route.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'] = operation;
    paths[openApiPath] = bucket;
  }

  return {
    openapi: '3.1.0',
    info: { title: INFO_TITLE, version: PUBLIC_API_VERSION, description: INFO_DESCRIPTION },
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: { ErrorBody: toSchema(ErrorBodySchema, 'output', 'ErrorBody') },
    },
  };
}

/** The document as committed in docs/openapi.json: 2-space JSON and a final newline. */
export function openApiDocumentText(routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES): string {
  return `${JSON.stringify(buildOpenApiDocument(routes), null, 2)}\n`;
}
