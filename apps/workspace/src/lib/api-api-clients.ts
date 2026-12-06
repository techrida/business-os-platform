import 'server-only';

import {
  API_CLIENT_STATUSES,
  type ApiClientCreatedDto,
  type ApiClientDto,
  type CreateApiClientBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-call';
import type { Session } from './session';

// Settings > Integrations > API clients (X-S09) on the routes of X-S08. The token passes through in the create
// answer only: nothing here logs it.

export const ApiClientSchema: z.ZodType<ApiClientDto> = z.object({
  id: z.guid(),
  name: z.string(),
  permissionKeys: z.array(z.string()),
  status: z.enum(API_CLIENT_STATUSES),
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  requestsPerMinute: z.number().int(),
  requestsPerDay: z.number().int(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});

const ApiClientListSchema = z.object({ items: z.array(ApiClientSchema) });

export const ApiClientCreatedSchema: z.ZodType<ApiClientCreatedDto> = z.object({
  client: ApiClientSchema,
  clientId: z.string().min(1),
  token: z.string().min(1),
  tokenUrl: z.string().min(1),
  scope: z.string().min(1),
});

/** `GET /v1/api-clients` (needs `integrations.api_clients.read`): every client of the company, unpaged. */
export async function listApiClients(session: Session): Promise<ApiClientDto[]> {
  return (await call(session, '/v1/api-clients', ApiClientListSchema)).items;
}

/** `POST /v1/api-clients` (needs `.write`): the only answer that carries the token. */
export function createApiClient(
  session: Session,
  body: CreateApiClientBody,
  idempotencyKey: string,
): Promise<ApiClientCreatedDto> {
  return call(
    session,
    '/v1/api-clients',
    ApiClientCreatedSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `POST /v1/api-clients/:id/revoke` (needs `.write`): no body. */
export function revokeApiClient(
  session: Session,
  id: string,
  idempotencyKey: string,
): Promise<ApiClientDto> {
  return call(session, '/v1/api-clients/' + seg(id) + '/revoke', ApiClientSchema, {
    method: 'POST',
    headers: { 'idempotency-key': idempotencyKey },
  });
}
