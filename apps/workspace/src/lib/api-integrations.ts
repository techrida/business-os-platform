import 'server-only';

import {
  ConnectionTestResultDtoSchema,
  IntegrationAdapterInfoDtoSchema,
  IntegrationCallDtoSchema,
  IntegrationConnectionDtoSchema,
  type ConnectionTestResultDto,
  type CreateConnectionBody,
  type IntegrationAdapterInfoDto,
  type IntegrationCallDto,
  type IntegrationConnectionDto,
  type UpdateConnectionBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

// Settings > Integrations > Connections (X-S07) on the routes of X-S06. Credentials travel in a create body only;
// nothing here logs one.

const AdapterListSchema = z.object({ items: z.array(IntegrationAdapterInfoDtoSchema) });
const ConnectionListSchema = z.object({ items: z.array(IntegrationConnectionDtoSchema) });
const CallPageSchema = z.object({
  items: z.array(IntegrationCallDtoSchema),
  total: z.number().int().min(0),
});

export interface IntegrationCallQuery {
  limit: number;
  offset: number;
  status?: IntegrationCallDto['status'] | undefined;
}

/** `GET /v1/integrations/adapters` (needs `integrations.connections.read`): the services that can be connected. */
export async function listAdapters(session: Session): Promise<IntegrationAdapterInfoDto[]> {
  return (await call(session, '/v1/integrations/adapters', AdapterListSchema)).items;
}

/** `GET /v1/integrations/connections` (needs `.read`): every connection of the company, unpaged. */
export async function listConnections(session: Session): Promise<IntegrationConnectionDto[]> {
  return (await call(session, '/v1/integrations/connections', ConnectionListSchema)).items;
}

/** `POST /v1/integrations/connections` (needs `.write`): a new connection in the draft state. */
export function createConnection(
  session: Session,
  body: CreateConnectionBody,
  idempotencyKey: string,
): Promise<IntegrationConnectionDto> {
  return call(
    session,
    '/v1/integrations/connections',
    IntegrationConnectionDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `PATCH /v1/integrations/connections/:id` (needs `.write`): the version guards against a stale card. */
export function updateConnection(
  session: Session,
  id: string,
  body: UpdateConnectionBody,
  idempotencyKey: string,
): Promise<IntegrationConnectionDto> {
  return call(
    session,
    '/v1/integrations/connections/' + seg(id),
    IntegrationConnectionDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** `POST /v1/integrations/connections/:id/test` (needs `.write`): no body and no key, by X-S06's route. */
export function testConnection(session: Session, id: string): Promise<ConnectionTestResultDto> {
  return call(
    session,
    '/v1/integrations/connections/' + seg(id) + '/test',
    ConnectionTestResultDtoSchema,
    { method: 'POST' },
  );
}

/** `GET /v1/integrations/connections/:id/calls` (needs `.read`): one page, newest first. */
export function listConnectionCalls(
  session: Session,
  id: string,
  query: IntegrationCallQuery,
): Promise<{ items: IntegrationCallDto[]; total: number }> {
  return call(
    session,
    listQuery('/v1/integrations/connections/' + seg(id) + '/calls', {
      limit: query.limit,
      offset: query.offset,
      status: query.status,
    }),
    CallPageSchema,
  );
}

/** `POST /v1/integrations/calls/:id/retry` (needs `.write`): queues a dead call again. */
export function retryCall(
  session: Session,
  callId: string,
  idempotencyKey: string,
): Promise<IntegrationCallDto> {
  return call(
    session,
    '/v1/integrations/calls/' + seg(callId) + '/retry',
    IntegrationCallDtoSchema,
    {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey },
    },
  );
}
