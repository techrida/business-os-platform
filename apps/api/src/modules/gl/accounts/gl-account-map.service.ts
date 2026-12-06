// Account roles and account links of one entity (P7 unit F04): which account each posting role uses, and which
// account a record of another module (an expense account, a bank account, a withholding code) posts to.
import type {
  GlAccountLinkDto,
  GlAccountLinkListQuery,
  GlAccountRoleDto,
  GlLinkOwnerDto,
  SetGlAccountLinksBody,
  SetGlAccountRolesBody,
} from '@bos/contracts';
import { forwardRef, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlConfigChangesService, type GlWriteResult } from './gl-config-changes.service';

@Injectable()
export class GlAccountMapService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    private readonly linkOwners: GlLinkOwnerRegistry,
    @Inject(forwardRef(() => GlConfigChangesService))
    private readonly changes: GlConfigChangesService,
  ) {}

  listRoles(): Promise<GlAccountRoleDto[]> {
    throw new Error('not implemented');
  }

  setRoles(_body: SetGlAccountRolesBody, _key: string): Promise<GlWriteResult<GlAccountRoleDto[]>> {
    throw new Error('not implemented');
  }

  listLinkOwners(): Promise<GlLinkOwnerDto[]> {
    throw new Error('not implemented');
  }

  listLinks(_query: GlAccountLinkListQuery): Promise<GlAccountLinkDto[]> {
    throw new Error('not implemented');
  }

  setLinks(_body: SetGlAccountLinksBody, _key: string): Promise<GlWriteResult<GlAccountLinkDto[]>> {
    throw new Error('not implemented');
  }

  checkRoles(_tx: DbTransaction, _scope: TxScope, _body: SetGlAccountRolesBody): Promise<void> {
    throw new Error('not implemented');
  }

  applyRoles(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _body: SetGlAccountRolesBody,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  checkLinks(_tx: DbTransaction, _scope: TxScope, _body: SetGlAccountLinksBody): Promise<void> {
    throw new Error('not implemented');
  }

  applyLinks(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _body: SetGlAccountLinksBody,
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
