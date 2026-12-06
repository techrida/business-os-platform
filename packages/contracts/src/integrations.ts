import { z } from 'zod';

const isoDateTime = z.iso.datetime({ offset: true });

export const INTEGRATION_CONNECTION_STATUSES = ['draft', 'active', 'error', 'disabled'] as const;
export const INTEGRATION_CALL_STATUSES = ['queued', 'running', 'succeeded', 'dead'] as const;
export const INTEGRATION_CALL_DIRECTIONS = ['out', 'in'] as const;

const ConnectionName = z.string().trim().min(1).max(120);
const JsonObject = z.record(z.string(), z.unknown());

export const IntegrationAdapterInfoDtoSchema = z.object({
  key: z.string(),
  operations: z.array(z.string()),
  hasInbound: z.boolean(),
  hasCredentials: z.boolean(),
});
export type IntegrationAdapterInfoDto = z.infer<typeof IntegrationAdapterInfoDtoSchema>;

export const IntegrationConnectionDtoSchema = z.object({
  id: z.string(),
  adapterKey: z.string(),
  name: z.string(),
  config: JsonObject,
  /** Credentials are never returned. */
  hasCredentials: z.boolean(),
  status: z.enum(INTEGRATION_CONNECTION_STATUSES),
  consecutiveFailures: z.number().int(),
  lastOkAt: isoDateTime.nullable(),
  lastError: z.string().nullable(),
  version: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type IntegrationConnectionDto = z.infer<typeof IntegrationConnectionDtoSchema>;

export const CreateConnectionBodySchema = z.strictObject({
  adapterKey: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .max(64),
  name: ConnectionName,
  config: JsonObject,
  credentials: JsonObject.optional(),
});
export type CreateConnectionBody = z.infer<typeof CreateConnectionBodySchema>;

export const UpdateConnectionBodySchema = z.strictObject({
  version: z.number().int().min(1),
  name: ConnectionName.optional(),
  config: JsonObject.optional(),
  credentials: JsonObject.optional(),
  status: z.literal('disabled').optional(),
});
export type UpdateConnectionBody = z.infer<typeof UpdateConnectionBodySchema>;

export const ConnectionTestResultDtoSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  status: z.enum(INTEGRATION_CONNECTION_STATUSES),
});
export type ConnectionTestResultDto = z.infer<typeof ConnectionTestResultDtoSchema>;

export const IntegrationCallDtoSchema = z.object({
  id: z.string(),
  connectionId: z.string(),
  direction: z.enum(INTEGRATION_CALL_DIRECTIONS),
  operation: z.string(),
  status: z.enum(INTEGRATION_CALL_STATUSES),
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  nextAttemptAt: isoDateTime.nullable(),
  requestSummary: z.unknown().nullable(),
  responseSummary: z.unknown().nullable(),
  externalRef: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: isoDateTime,
  finishedAt: isoDateTime.nullable(),
});
export type IntegrationCallDto = z.infer<typeof IntegrationCallDtoSchema>;

export const ListIntegrationCallsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(INTEGRATION_CALL_STATUSES).optional(),
  direction: z.enum(INTEGRATION_CALL_DIRECTIONS).optional(),
});
export type ListIntegrationCallsQuery = z.infer<typeof ListIntegrationCallsQuerySchema>;
