// The chart of accounts of one entity (P7 unit F04): list, add, change, retire, and load the default chart. Each
// write goes through GlConfigChangesService.route: applied at once in setup, stored for approval from trial on.
import type {
  CreateGlAccountBody,
  GlAccountDto,
  GlAccountListQuery,
  GlConfigChangePayload,
  LoadChartTemplateBody,
  RetireGlAccountBody,
  UpdateGlAccountBody,
} from '@bos/contracts';
import { forwardRef, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlConfigChangesService, type GlWriteResult } from './gl-config-changes.service';

export const GL_ACCOUNT_ERROR_CODES = {
  gl_account_code_taken: HttpStatus.CONFLICT,
  gl_account_has_lines: HttpStatus.CONFLICT,
  gl_account_in_use: HttpStatus.CONFLICT,
  gl_chart_not_empty: HttpStatus.CONFLICT,
  gl_account_parent_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_role_account_type_mismatch: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_role_account_not_postable: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_link_purpose_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlAccountErrorCode = keyof typeof GL_ACCOUNT_ERROR_CODES;

export class GlAccountError extends HttpException {
  constructor(
    readonly code: GlAccountErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_ACCOUNT_ERROR_CODES[code]);
  }
}

@Injectable()
export class GlAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    @Inject(forwardRef(() => GlConfigChangesService))
    private readonly changes: GlConfigChangesService,
    private readonly linkOwners: GlLinkOwnerRegistry,
  ) {}

  list(_query: GlAccountListQuery): Promise<GlAccountDto[]> {
    throw new Error('not implemented');
  }

  create(_body: CreateGlAccountBody, _key: string): Promise<GlWriteResult<GlAccountDto>> {
    throw new Error('not implemented');
  }

  update(
    _id: string,
    _body: UpdateGlAccountBody,
    _key: string,
  ): Promise<GlWriteResult<GlAccountDto>> {
    throw new Error('not implemented');
  }

  retire(
    _id: string,
    _body: RetireGlAccountBody,
    _key: string,
  ): Promise<GlWriteResult<GlAccountDto>> {
    throw new Error('not implemented');
  }

  loadTemplate(_body: LoadChartTemplateBody, _key: string): Promise<GlWriteResult<GlAccountDto[]>> {
    throw new Error('not implemented');
  }

  validate(_tx: DbTransaction, _scope: TxScope, _payload: GlConfigChangePayload): Promise<void> {
    throw new Error('not implemented');
  }

  applyCreate(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _body: CreateGlAccountBody,
    _isExample?: boolean,
  ): Promise<string> {
    throw new Error('not implemented');
  }

  applyUpdate(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _id: string,
    _body: UpdateGlAccountBody,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  applyRetire(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _id: string,
    _body: RetireGlAccountBody,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  applyTemplate(_tx: DbTransaction, _scope: TxScope, _actor: Actor): Promise<void> {
    throw new Error('not implemented');
  }

  dtos(_q: Db | DbTransaction, _scope: TxScope, _ids?: readonly string[]): Promise<GlAccountDto[]> {
    throw new Error('not implemented');
  }
}
