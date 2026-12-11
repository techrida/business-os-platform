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

/** The OpenAPI 3.1 document of the public API, built from the route list. Throws, naming the route, on a bad row. */
export function buildOpenApiDocument(routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES): OpenApiDocument { throw new Error('not implemented'); }

/** The document as committed in docs/openapi.json: 2-space JSON and a final newline. */
export function openApiDocumentText(routes: readonly PublicApiRoute[] = PUBLIC_API_ROUTES): string { throw new Error('not implemented'); }
