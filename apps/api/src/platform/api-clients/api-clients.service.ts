// API clients (X-S08): create a ZITADEL service account and its row, revoke it, and find the client of a token.
import type { ApiClientCreatedDto, ApiClientDto, CreateApiClientBody } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import {
  ApiClientDirectory,
  type MachineClient,
  type RequestLimitResult,
} from '../authz/api-client-directory';
import { AppConfig } from '../config/config';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import type { Actor, TxScope } from '../db/tx';
import { UsersStore } from '../users/users.store';
import { ZitadelAdminClient } from '../users/zitadel-admin.client';
import { PUBLIC_API_PERMISSION_KEYS } from './api-clients.constants';
import { RequestLimiter } from './request-limiter';

@Injectable()
export class ApiClientsService extends ApiClientDirectory {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly users: UsersStore,
    private readonly zitadel: ZitadelAdminClient,
    private readonly audit: AuditService,
    private readonly limiter: RequestLimiter,
    private readonly config: AppConfig,
    @Optional()
    @Inject(PUBLIC_API_PERMISSION_KEYS)
    private readonly allowedKeys?: readonly string[],
  ) {
    super();
  }

  list(_scope: TxScope): Promise<ApiClientDto[]> {
    throw new Error('not implemented');
  }

  /** Changed from the ledger's (tx, body, createdBy): ZITADEL is called before and after the transaction. */
  create(
    _scope: TxScope,
    _actor: Actor,
    _idempotencyKey: string,
    _body: CreateApiClientBody,
  ): Promise<ApiClientCreatedDto> {
    throw new Error('not implemented');
  }

  /** The database part of a revoke, inside the caller's transaction. */
  revoke(_tx: DbTransaction, _id: string, _revokedBy: string): Promise<ApiClientDto> {
    throw new Error('not implemented');
  }

  /** The route's command: withTx + withIdempotency around revoke, then ZITADEL deactivation after commit. */
  revokeCommand(
    _scope: TxScope,
    _actor: Actor,
    _idempotencyKey: string,
    _id: string,
  ): Promise<ApiClientDto> {
    throw new Error('not implemented');
  }

  findByZitadelUserId(_scope: TxScope, _zitadelUserId: string): Promise<MachineClient | null> {
    throw new Error('not implemented');
  }

  hit(_tenantId: string, _client: MachineClient): Promise<RequestLimitResult> {
    throw new Error('not implemented');
  }

  recordUse(_scope: TxScope, _apiClientId: string): void {
    throw new Error('not implemented');
  }
}
