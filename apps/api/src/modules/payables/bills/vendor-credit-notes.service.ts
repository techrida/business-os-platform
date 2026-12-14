import type { vendorBills } from '@bos/db';
import type { Dec } from '@bos/money-rules';
import { HttpException, Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';

export const VENDOR_CREDIT_NOTE_ERROR_CODES = {
  CREDIT_NOTE_EXCEEDS_BILL: 409,
  CREDIT_NOTE_BILL_INVALID: 409,
  FX_RATE_REQUIRED: 422,
} as const;
export type VendorCreditNoteErrorCode = keyof typeof VENDOR_CREDIT_NOTE_ERROR_CODES;

export class VendorCreditNoteError extends HttpException {
  constructor(
    readonly code: VendorCreditNoteErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super(
      { code, message, ...(details ? { details } : {}) },
      VENDOR_CREDIT_NOTE_ERROR_CODES[code],
    );
  }
}

/** Statuses a credit note counts toward the credited total in (every status except the three dead ones). */
export const LIVE_CREDIT_NOTE_EXCLUDED = ['discarded', 'rejected', 'voided'] as const;
export const CREDITABLE_BILL_STATUSES = ['approved', 'partially_paid', 'paid'] as const;

type BillRow = typeof vendorBills.$inferSelect;

@Injectable()
export class VendorCreditNotesService {
  constructor(private readonly ledger: LedgerService) {}

  /** Reads (and locks) the credited bill and checks it may take a credit note of `gross`. */
  async creditedBill(
    _tx: DbTransaction,
    _scope: TxScope,
    _input: {
      vendorId: string;
      currency: string;
      creditsBillId: string;
      gross: Dec;
      excludeNoteId?: string;
    },
    _lock: 'share' | 'update',
  ): Promise<BillRow> {
    throw new Error('not implemented');
  }

  /** The approval posting of a credit note: debit item, settlement of the bill, event, tax period, bill status. */
  async post(_tx: DbTransaction, _scope: TxScope, _actor: Actor, _note: BillRow): Promise<void> {
    throw new Error('not implemented');
  }
}
