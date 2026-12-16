import {
  type CreateStockCountBody,
  type ListStockCountsQuery,
  type StockCountListItem,
  type StockCountView,
  type StockCountVersionBody,
  type PutStockCountLinesBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { StockCountsCaller } from './stock-counts.caller';

export const STOCK_COUNT_CLOCK = Symbol('STOCK_COUNT_CLOCK');

@Injectable()
export class StockCountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockCountsCaller,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    private readonly adjustments: StockAdjustmentsService,
    @Optional() @Inject(STOCK_COUNT_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  list(_query: ListStockCountsQuery): Promise<{ rows: StockCountListItem[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  create(_body: CreateStockCountBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  start(_id: string, _body: StockCountVersionBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  putLines(_id: string, _body: PutStockCountLinesBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  submit(_id: string, _body: StockCountVersionBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  review(_id: string, _body: StockCountVersionBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  cancel(_id: string, _body: StockCountVersionBody, _idempotencyKey: string): Promise<StockCountView> {
    throw new Error('not implemented');
  }

  onAdjustmentDecided(
    _tx: DbTransaction,
    _scope: TxScope,
    _adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
