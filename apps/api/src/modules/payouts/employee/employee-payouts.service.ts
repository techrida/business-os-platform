import type {
  DocumentVersionDto,
  EmployeePayableDto,
  EmployeePayableListQuery,
  EmployeePayoutProofFileBody,
  PayoutDetailDto,
  RecordEmployeePayoutBody,
} from '@bos/contracts';
import type { Db } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB } from '../../../platform/db/db.module';
import { NotifyService } from '../../../platform/notify/notify.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { EmployeePayoutsCaller } from './employee-payouts.caller';

@Injectable()
export class EmployeePayoutsService {
  constructor(
    @Inject(DB) _db: Db,
    _caller: EmployeePayoutsCaller,
    _audit: AuditService,
    _documents: DocumentsService,
    _notify: NotifyService,
    _handoffs: ExpensePayoutPort,
    _bankAccounts: EmployeeBankAccountsService,
    _payouts: PayoutsService,
    _read: PayoutReadService,
  ) {}

  list(_query: EmployeePayableListQuery): Promise<{ rows: EmployeePayableDto[]; total: number }> {
    throw new Error('not implemented');
  }

  record(_body: RecordEmployeePayoutBody, _idempotencyKey: string): Promise<PayoutDetailDto> {
    throw new Error('not implemented');
  }

  createProofFile(
    _body: EmployeePayoutProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    throw new Error('not implemented');
  }

  receiveProofFile(
    _documentId: string,
    _versionId: string,
    _src: Readable,
    _contentLength: number,
  ): Promise<DocumentVersionDto> {
    throw new Error('not implemented');
  }
}
