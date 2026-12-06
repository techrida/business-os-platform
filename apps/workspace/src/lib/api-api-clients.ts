import 'server-only';

import {
  API_CLIENT_STATUSES,
  type ApiClientCreatedDto,
  type ApiClientDto,
  type CreateApiClientBody,
} from '@bos/contracts';
import { z } from 'zod';

import type { Session } from './session';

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

export const ApiClientCreatedSchema: z.ZodType<ApiClientCreatedDto> = z.object({
  client: ApiClientSchema,
  clientId: z.string().min(1),
  token: z.string().min(1),
  tokenUrl: z.string().min(1),
  scope: z.string().min(1),
});

export function listApiClients(session: Session): Promise<ApiClientDto[]> {
  void session;
  throw new Error('not implemented');
}

export function createApiClient(
  session: Session,
  body: CreateApiClientBody,
  idempotencyKey: string,
): Promise<ApiClientCreatedDto> {
  void session;
  void body;
  void idempotencyKey;
  throw new Error('not implemented');
}

export function revokeApiClient(
  session: Session,
  id: string,
  idempotencyKey: string,
): Promise<ApiClientDto> {
  void session;
  void id;
  void idempotencyKey;
  throw new Error('not implemented');
}
