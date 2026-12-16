// Approval subject for stock_adjustment (unit S32). No link method: /inventory/... is outside the email allow-list.
import {
  STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  type StockAdjustmentReasonCode,
  type StockAdjustmentSource,
} from '@bos/contracts';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { ApprovalContext } from '../../approvals/context';
import type { ApprovalSubject } from '../../approvals/requests.service';
import type { StockAdjustmentsService } from './stock-adjustments.service';

export interface StockAdjustmentApprovalFacts {
  totalValueNpr: string;
  needsManagement: boolean;
  reasonCode: StockAdjustmentReasonCode;
  source: StockAdjustmentSource;
}

export class StockAdjustmentSubject implements ApprovalSubject {
  readonly documentType = STOCK_ADJUSTMENT_DOCUMENT_TYPE;

  constructor(private readonly adjustments: StockAdjustmentsService) {}

  onDecided(
    _tx: DbTransaction,
    _documentId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }

  context(
    _q: Db,
    _scope: TxScope,
    _request: { documentId: string },
    _viewer: Principal,
  ): Promise<ApprovalContext | null> {
    throw new Error('not implemented');
  }
}
