import type {
  BankReconciliationDetailDto,
  BankReconciliationDto,
  BankReconciliationListQuery,
  ExcludeStatementLineBody,
  MatchBody,
  ReopenReconciliationBody,
  StartBankReconciliationBody,
  UnmatchBody,
  VersionBody,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { ApprovalsService } from '../../approvals/requests.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { BankReconciliationReader } from './bank-reconciliation.reader';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';

export const BANK_RECONCILIATION_ERROR_CODES = {
  RECONCILIATION_OPEN_EXISTS: HttpStatus.CONFLICT,
  RECONCILIATION_DATE_BEFORE_LAST: HttpStatus.CONFLICT,
  MATCH_ITEM_TAKEN: HttpStatus.CONFLICT,
  MATCH_AMOUNT_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  RECONCILIATION_NOT_BALANCED: HttpStatus.CONFLICT,
  RECONCILIATION_LATER_EXISTS: HttpStatus.CONFLICT,
} as const;

export type BankReconciliationErrorCode = keyof typeof BANK_RECONCILIATION_ERROR_CODES;

export class BankReconciliationError extends HttpException {
  constructor(
    readonly code: BankReconciliationErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super(
      { code, message, ...(details ? { details } : {}) },
      BANK_RECONCILIATION_ERROR_CODES[code],
    );
  }
}

export const BANK_RECONCILIATION_AUDIT_ENTITY = 'bank_reconciliations';

@Injectable()
export class BankReconciliationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankReconciliationsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    private readonly reader: BankReconciliationReader,
  ) {}

  list(_query: BankReconciliationListQuery): Promise<{
    rows: BankReconciliationDto[];
    total: number;
  }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  start(_body: StartBankReconciliationBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  match(_id: string, _body: MatchBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  unmatch(_id: string, _body: UnmatchBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  exclude(
    _id: string,
    _body: ExcludeStatementLineBody,
    _key: string,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  submit(_id: string, _body: VersionBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  reopen(
    _id: string,
    _body: ReopenReconciliationBody,
    _key: string,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  applyApproved(_tx: DbTransaction, _reconciliationId: string): Promise<void> {
    throw new Error('not implemented');
  }

  markReturned(_tx: DbTransaction, _reconciliationId: string): Promise<void> {
    throw new Error('not implemented');
  }
}
