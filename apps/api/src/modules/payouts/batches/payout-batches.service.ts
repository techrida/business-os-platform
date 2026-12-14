import type {
  CancelPayoutBatchBody,
  ConfirmPayoutBatchBody,
  CreatePayoutBatchBody,
  ExportPayoutBatchBody,
  PayoutBatchDetailDto,
  PayoutBatchDto,
  PayoutBatchListQuery,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { CompanyAccountsLookup } from '../../company-accounts/company-accounts.lookup';
import { LedgerService } from '../../ledger/ledger.service';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsCaller } from '../payouts.caller';
import { PayoutsService } from '../payouts.service';
import { PAYOUT_BATCH_EXPORT_JOB } from './payout-batch-owner.policy';

export { PAYOUT_BATCH_EXPORT_JOB };

export const PAYOUT_BATCHES_CLOCK = Symbol('PAYOUT_BATCHES_CLOCK');
export const PAYOUT_BATCH_AUDIT_ENTITY = 'payout_batches';
export const PAYOUT_BATCH_SERIES = 'PB';

export const PAYOUT_BATCH_ERROR_CODES = {
  BATCH_PAYOUT_NOT_ELIGIBLE: HttpStatus.CONFLICT,
  BATCH_MIXED_CURRENCY: HttpStatus.CONFLICT,
  BATCH_PAYEE_BANK_MISSING: HttpStatus.CONFLICT,
  BATCH_NOT_EXPORTED: HttpStatus.CONFLICT,
  sole_eligible_reason_required: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type PayoutBatchErrorCode = keyof typeof PAYOUT_BATCH_ERROR_CODES;

export class PayoutBatchError extends HttpException {
  constructor(
    readonly code: PayoutBatchErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYOUT_BATCH_ERROR_CODES[code]);
  }
}

@Injectable()
export class PayoutBatchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayoutsCaller,
    private readonly accounts: CompanyAccountsLookup,
    private readonly documents: DocumentsService,
    private readonly ledger: LedgerService,
    private readonly notify: NotifyService,
    private readonly numbering: NumberingService,
    private readonly payouts: PayoutsService,
    private readonly payoutRead: PayoutReadService,
    @Optional() private readonly roleCache: RoleCache = new RoleCache(db),
    @Optional() @Inject(PAYOUT_BATCHES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  list(query: PayoutBatchListQuery): Promise<{ rows: PayoutBatchDto[]; total: number }> {
    void query;
    throw new Error('not built');
  }

  get(id: string): Promise<PayoutBatchDetailDto> {
    void id;
    throw new Error('not built');
  }

  create(body: CreatePayoutBatchBody, idempotencyKey: string): Promise<PayoutBatchDetailDto> {
    void body;
    void idempotencyKey;
    throw new Error('not built');
  }

  createBatch(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: { fromBankAccountId: string; payoutIds: string[]; containsSalary: boolean },
  ): Promise<{ id: string; number: string }> {
    void tx;
    void scope;
    void actor;
    void input;
    throw new Error('not built');
  }

  export(
    id: string,
    body: ExportPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    void id;
    void body;
    void idempotencyKey;
    throw new Error('not built');
  }

  confirm(
    id: string,
    body: ConfirmPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    void id;
    void body;
    void idempotencyKey;
    throw new Error('not built');
  }

  cancel(
    id: string,
    body: CancelPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    void id;
    void body;
    void idempotencyKey;
    throw new Error('not built');
  }
}
