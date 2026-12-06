import { z } from 'zod';

import type { Permission } from './authz.js';

const isoDateTime = z.iso.datetime({ offset: true });

export const API_CLIENT_STATUSES = ['active', 'revoked', 'expired'] as const;

/** The permission keys an API client may be given: exactly the keys used by a route marked @PublicApi(). */
export const PUBLIC_API_PERMISSIONS: readonly { key: Permission; label: string }[] = [
  // POST /v1/public/leads (X-S11). Until X-S11 marks that route @PublicApi(), a client holding the key can call nothing.
  { key: 'crm.lead.write', label: 'Create leads' },
];

export const ApiClientDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  permissionKeys: z.array(z.string()),
  status: z.enum(API_CLIENT_STATUSES),
  expiresAt: isoDateTime.nullable(),
  lastUsedAt: isoDateTime.nullable(),
  requestsPerMinute: z.number().int(),
  requestsPerDay: z.number().int(),
  createdAt: isoDateTime,
  revokedAt: isoDateTime.nullable(),
});
export type ApiClientDto = z.infer<typeof ApiClientDtoSchema>;

export const CreateApiClientBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  permissionKeys: z.array(z.string().min(1).max(100)).min(1).max(50),
  expiresAt: isoDateTime.nullable(),
});
export type CreateApiClientBody = z.infer<typeof CreateApiClientBodySchema>;

export const ApiClientCreatedDtoSchema = z.object({
  client: ApiClientDtoSchema,
  /** The machine's client id (its ZITADEL user name). */
  clientId: z.string(),
  /** The client secret. Shown once. Never logged, never stored by the API. */
  token: z.string(),
  /** Where the machine exchanges clientId and token for an access token (OAuth client credentials). */
  tokenUrl: z.string(),
  /** The scope to ask for, so the access token carries this API's audience and the company claim. */
  scope: z.string(),
});
export type ApiClientCreatedDto = z.infer<typeof ApiClientCreatedDtoSchema>;
