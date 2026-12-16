import type { StockAdjustmentReasonCode } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';

export interface StockCloseCheck {
  cutoffDate: string;
  /** Sum of `stock_movements.value_npr` with `occurred_on <= cutoffDate`. */
  stockValueNpr: string;
  /** Adjustments in `draft` or `pending_approval` with `occurred_on <= cutoffDate` or no date yet. */
  unapprovedAdjustments: {
    id: string;
    number: string | null;
    status: 'draft' | 'pending_approval';
    reasonCode: StockAdjustmentReasonCode;
    totalValueNpr: string;
  }[];
  /** One row per stock receipt with a balance other than zero at the cutoff. */
  receiptClearing: {
    receiptId: string;
    receiptNumber: string;
    receivedOn: string;
    receivedValueNpr: string;
    clearedValueNpr: string;
    balanceNpr: string;
  }[];
  receiptClearingTotalNpr: string;
}

@Injectable()
export class StockCloseReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly valuation: GlStockValuationService,
  ) {}

  closeCheck(scope: TxScope, cutoffDate: string): Promise<StockCloseCheck> {
    void this.db;
    void this.valuation;
    void scope;
    void cutoffDate;
    throw new Error('not implemented');
  }
}
