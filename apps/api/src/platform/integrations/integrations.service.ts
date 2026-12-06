// The adapter frame (unit X-S06): connections with sealed credentials, calls queued in the caller's transaction,
// "test connection", the call log, retry of a dead call, and signed inbound messages.
import type {
  ConnectionTestResultDto,
  CreateConnectionBody,
  IntegrationAdapterInfoDto,
  IntegrationCallDto,
  IntegrationConnectionDto,
  UpdateConnectionBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import type { Actor, TxScope } from '../db/tx';
import type { InboundRequest, IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { IntegrationSecrets } from './integration-secrets';

@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly registry: AdapterRegistry,
    private readonly secrets: IntegrationSecrets,
    private readonly audit: AuditService,
  ) {}

  registerAdapter(_adapter: IntegrationAdapter): void {
    throw new Error('not implemented');
  }

  call(
    _tx: DbTransaction,
    _connectionId: string,
    _operation: string,
    _input: unknown,
    _options: { idempotencyKey: string },
  ): Promise<{ callId: string; created: boolean }> {
    throw new Error('not implemented');
  }

  listAdapters(): IntegrationAdapterInfoDto[] {
    throw new Error('not implemented');
  }

  listConnections(_scope: TxScope): Promise<IntegrationConnectionDto[]> {
    throw new Error('not implemented');
  }

  createConnection(
    _tx: DbTransaction,
    _body: CreateConnectionBody,
    _createdBy: string,
  ): Promise<IntegrationConnectionDto> {
    throw new Error('not implemented');
  }

  updateConnection(
    _tx: DbTransaction,
    _id: string,
    _body: UpdateConnectionBody,
  ): Promise<IntegrationConnectionDto> {
    throw new Error('not implemented');
  }

  /** No tx argument: the adapter's test is a network call and runs between transactions. */
  testConnection(_scope: TxScope, _actor: Actor, _id: string): Promise<ConnectionTestResultDto> {
    throw new Error('not implemented');
  }

  listCalls(
    _scope: TxScope,
    _connectionId: string,
    _query: { limit: number; offset: number; status?: string; direction?: string },
  ): Promise<{ items: IntegrationCallDto[]; total: number }> {
    throw new Error('not implemented');
  }

  retryCall(_tx: DbTransaction, _callId: string): Promise<IntegrationCallDto> {
    throw new Error('not implemented');
  }

  /** One write: transaction and the Idempotency-Key replay keyed to the entity. */
  command<T>(
    _scope: TxScope,
    _actor: Actor,
    _command: string,
    _key: string,
    _body: unknown,
    _status: number,
    _work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    throw new Error('not implemented');
  }

  /** One inbound message, after InboundOwnerLookup found the connection's tenant and entity. */
  receiveInbound(
    _owner: TxScope,
    _adapter: IntegrationAdapter,
    _connectionId: string,
    _request: InboundRequest,
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
