import 'server-only';

import type {
  ConnectionTestResultDto,
  CreateConnectionBody,
  IntegrationAdapterInfoDto,
  IntegrationCallDto,
  IntegrationConnectionDto,
  UpdateConnectionBody,
} from '@bos/contracts';

import type { Session } from './session';

// Settings > Integrations > Connections (X-S07) on the routes of X-S06. Credentials travel in a create body only;
// nothing here logs one.

export interface IntegrationCallQuery {
  limit: number;
  offset: number;
  status?: IntegrationCallDto['status'] | undefined;
}

export function listAdapters(_session: Session): Promise<IntegrationAdapterInfoDto[]> {
  throw new Error('not implemented');
}

export function listConnections(_session: Session): Promise<IntegrationConnectionDto[]> {
  throw new Error('not implemented');
}

export function createConnection(
  _session: Session,
  _body: CreateConnectionBody,
  _idempotencyKey: string,
): Promise<IntegrationConnectionDto> {
  throw new Error('not implemented');
}

export function updateConnection(
  _session: Session,
  _id: string,
  _body: UpdateConnectionBody,
  _idempotencyKey: string,
): Promise<IntegrationConnectionDto> {
  throw new Error('not implemented');
}

export function testConnection(_session: Session, _id: string): Promise<ConnectionTestResultDto> {
  throw new Error('not implemented');
}

export function listConnectionCalls(
  _session: Session,
  _id: string,
  _query: IntegrationCallQuery,
): Promise<{ items: IntegrationCallDto[]; total: number }> {
  throw new Error('not implemented');
}

export function retryCall(
  _session: Session,
  _callId: string,
  _idempotencyKey: string,
): Promise<IntegrationCallDto> {
  throw new Error('not implemented');
}
