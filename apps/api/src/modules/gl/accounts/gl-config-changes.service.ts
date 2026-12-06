// Chart, role and link changes that wait for a second Finance person (P7 unit F04). While the books are in setup a
// change applies at once; from trial on it is stored in gl_config_changes and sent for approval, and applies when
// approved (GlConfigChangeSubject).
import type {
  GlConfigChangeDto,
  GlConfigChangeListQuery,
  GlConfigChangePayload,
  VersionBody,
} from '@bos/contracts';
import { forwardRef, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlAccountsService } from './gl-accounts.service';

/** What a chart, role or link write answers: applied now (200 or 201) or waiting (202). */
export type GlWriteResult<T> =
  { status: 200 | 201; body: T } | { status: 202; body: GlConfigChangeDto };

/** Thrown inside the transaction so it rolls back (idempotency claim included); the caller answers 422. */
export class NoEligibleApprover extends Error {
  constructor() {
    super('no eligible approver');
  }
}

export const isNoEligibleApprover = (error: unknown): error is NoEligibleApprover =>
  error instanceof NoEligibleApprover;

@Injectable()
export class GlConfigChangesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    @Inject(forwardRef(() => GlAccountsService)) private readonly accounts: GlAccountsService,
    @Inject(forwardRef(() => GlAccountMapService)) private readonly map: GlAccountMapService,
  ) {}

  booksState(_tx: DbTransaction, _scope: TxScope): Promise<'setup' | 'trial' | 'live'> {
    throw new Error('not implemented');
  }

  route<T>(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payload: GlConfigChangePayload,
    _applyNow: () => Promise<{ status: 200 | 201; body: T }>,
  ): Promise<GlWriteResult<T>> {
    throw new Error('not implemented');
  }

  list(_query: GlConfigChangeListQuery): Promise<{ rows: GlConfigChangeDto[]; total: number }> {
    throw new Error('not implemented');
  }

  withdraw(_id: string, _body: VersionBody, _key: string): Promise<GlConfigChangeDto> {
    throw new Error('not implemented');
  }

  applyApproved(_tx: DbTransaction, _changeId: string): Promise<void> {
    throw new Error('not implemented');
  }

  markRejected(_tx: DbTransaction, _changeId: string): Promise<void> {
    throw new Error('not implemented');
  }
}
