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

/** The OpenAPI 3.1 document of the public API, built from the route list. Throws, naming the route, on a bad row. */
export function buildOpenApiDocument(
  routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES,
): OpenApiDocument {
  throw new Error('not implemented');
}

/** The document as committed in docs/openapi.json: 2-space JSON and a final newline. */
export function openApiDocumentText(routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES): string {
  throw new Error('not implemented');
}
