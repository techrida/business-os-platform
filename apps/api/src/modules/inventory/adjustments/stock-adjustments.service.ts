// Stock adjustments service (P7 unit S32): drafts, evidence files, submit, approval effect and opening balances.
import type {
  CreateStockAdjustmentBody,
  LegacySerialView,
  LinkStockAdjustmentFileBody,
  ListLegacySerialsQuery,
  ListStockAdjustmentsQuery,
  StockAdjustmentLineBody,
  StockAdjustmentListItem,
  StockAdjustmentReasonCode,
  StockAdjustmentSource,
  StockAdjustmentVersionBody,
  StockAdjustmentView,
  UpdateStockAdjustmentBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { StockAdjustmentsCaller } from './stock-adjustments.caller';

export const STOCK_ADJUSTMENT_CLOCK = Symbol('STOCK_ADJUSTMENT_CLOCK');

export interface StockAdjustmentFromSource {
  source: 'count' | 'return' | 'import' | 'activation';
  sourceId: string | null;
  reasonCode: StockAdjustmentReasonCode;
  warehouseId: string;
  note: string | null;
  occurredOn: string | null;
  evidenceDocumentIds: string[];
  sodUserIds: string[];
  lines: StockAdjustmentLineBody[];
  submit: boolean;
}

export type StockAdjustmentDecidedHandler = (
  tx: DbTransaction,
  scope: TxScope,
  adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
) => Promise<void>;

@Injectable()
export class StockAdjustmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockAdjustmentsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    private readonly notify: NotifyService,
    private readonly ledger: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    private readonly events: EventsService,
    @Optional() @Inject(STOCK_ADJUSTMENT_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  list(_query: ListStockAdjustmentsQuery): Promise<{ rows: StockAdjustmentListItem[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  create(_body: CreateStockAdjustmentBody, _idempotencyKey: string): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  update(
    _id: string,
    _body: UpdateStockAdjustmentBody,
    _idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  linkFile(
    _id: string,
    _body: LinkStockAdjustmentFileBody,
    _idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  removeFile(_id: string, _documentId: string, _idempotencyKey: string): Promise<void> {
    throw new Error('not implemented');
  }

  submit(
    _id: string,
    _body: StockAdjustmentVersionBody,
    _idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  discard(
    _id: string,
    _body: StockAdjustmentVersionBody,
    _idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    throw new Error('not implemented');
  }

  listLegacySerials(
    _query: ListLegacySerialsQuery,
  ): Promise<{ rows: LegacySerialView[]; total: number }> {
    throw new Error('not implemented');
  }

  createFromSource(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: StockAdjustmentFromSource,
  ): Promise<{ id: string }> {
    throw new Error('not implemented');
  }

  registerDecidedHandler(
    _source: StockAdjustmentSource,
    _handler: StockAdjustmentDecidedHandler,
  ): void {
    throw new Error('not implemented');
  }

  /** Called by StockAdjustmentSubject only. */
  decide(
    _tx: DbTransaction,
    _id: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
