// Pure rules of API clients (X-S08 8d): the row to DTO mappers and the errors the service throws.
import type { ApiClientDto } from '@bos/contracts';
import type { apiClients } from '@bos/db';
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { MachineClient } from '../authz/api-client-directory';

export type ApiClientRow = typeof apiClients.$inferSelect;

export function toApiClientDto(row: ApiClientRow): ApiClientDto {
  return {
    id: row.id,
    name: row.name,
    permissionKeys: row.permissionKeys,
    status: row.status,
    expiresAt: row.expiresAt === null ? null : row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
    requestsPerMinute: row.requestsPerMinute,
    requestsPerDay: row.requestsPerDay,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
  };
}

export function toMachineClient(row: ApiClientRow): MachineClient {
  return {
    id: row.id,
    userId: row.userId,
    organizationId: row.organizationId,
    status: row.status,
    permissionKeys: row.permissionKeys,
    requestsPerMinute: row.requestsPerMinute,
    requestsPerDay: row.requestsPerDay,
    expiresAt: row.expiresAt,
  };
}

/** The detail key naming which rule refused a create. */
export const API_CLIENT_RULE_DETAIL = 'rule';

export function apiClientNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'API client not found' });
}

export function notActive(): ConflictException {
  return new ConflictException({ code: 'conflict', message: 'This API client is not active.' });
}

export function alreadyCreated(): ConflictException {
  return new ConflictException({
    code: 'conflict',
    message:
      'This API client was already created. Its secret is shown only once: revoke it and create a new one if the secret was lost.',
  });
}

/** A create rule refused the request; `field` is the body field the client shows the message next to. */
export function unprocessable(
  field: string,
  rule: string,
  message: string,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'unprocessable',
    message,
    details: { [field]: message, [API_CLIENT_RULE_DETAIL]: rule },
    fieldErrors: { [field]: message },
  });
}

export function providerFailed(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'unavailable',
    message: 'The identity provider could not create the client. Try again.',
  });
}
