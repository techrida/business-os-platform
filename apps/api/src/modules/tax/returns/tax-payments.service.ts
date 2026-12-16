import type { Readable } from 'node:stream';

import type {
  DocumentVersionDto,
  PayoutDetailDto,
  RecordTaxPaymentBody,
  TaxPaymentKind,
  TaxProofFileBody,
} from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import type { VatPeriod } from './tax-return.reader';
import { TaxReturnsCaller } from './tax-returns.caller';

export const TAX_PAYMENT_AUDIT_ENTITY = 'tax_payments';

@Injectable()
export class TaxPaymentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: TaxReturnsCaller,
    private readonly documents: DocumentsService,
    private readonly notify: NotifyService,
    private readonly payouts: PayoutsService,
    private readonly read: PayoutReadService,
  ) {}
  record(_body: RecordTaxPaymentBody, _idempotencyKey: string): Promise<PayoutDetailDto> {
    throw new Error('not implemented');
  }
  createProofFile(
    _body: TaxProofFileBody,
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
  remaining(
    _tx: DbTransaction,
    _scope: TxScope,
    _kind: TaxPaymentKind,
    _period: VatPeriod,
  ): Promise<string> {
    throw new Error('not implemented');
  }
}
