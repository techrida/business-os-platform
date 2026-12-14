import { scoped, vendorBills } from '@bos/db';
import { parseDecimal, type Dec } from '@bos/money-rules';
import { HttpException, Injectable } from '@nestjs/common';
import { and, eq, ne, notInArray, sql } from 'drizzle-orm';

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
    tx: DbTransaction,
    scope: TxScope,
    input: {
      vendorId: string;
      currency: string;
      creditsBillId: string;
      gross: Dec;
      excludeNoteId?: string;
    },
    lock: 'share' | 'update',
  ): Promise<BillRow> {
    const [bill] = await tx
      .select()
      .from(vendorBills)
      .where(scoped(scope).where(vendorBills, eq(vendorBills.id, input.creditsBillId)))
      .for(lock === 'share' ? 'share' : 'update');
    if (
      bill === undefined ||
      bill.kind !== 'bill' ||
      bill.vendorId !== input.vendorId ||
      bill.currency !== input.currency ||
      !(CREDITABLE_BILL_STATUSES as readonly string[]).includes(bill.status)
    ) {
      throw new VendorCreditNoteError(
        'CREDIT_NOTE_BILL_INVALID',
        'A credit note must name a posted bill of the same vendor',
      );
    }

    const [sumRow] = await tx
      .select({
        total: sql<string>`coalesce(sum(${vendorBills.netTotal} + ${vendorBills.vatTotal}), 0)::text`,
      })
      .from(vendorBills)
      .where(
        scoped(scope).where(
          vendorBills,
          and(
            eq(vendorBills.creditsBillId, bill.id),
            eq(vendorBills.kind, 'vendor_credit_note'),
            notInArray(vendorBills.status, [...LIVE_CREDIT_NOTE_EXCLUDED]),
            ...(input.excludeNoteId === undefined
              ? []
              : [ne(vendorBills.id, input.excludeNoteId)]),
          ),
        ),
      );

    const others = parseDecimal(sumRow?.total ?? '0');
    const billTotal = parseDecimal(bill.netTotal).plus(bill.vatTotal);
    const creditedTotal = others.plus(input.gross);
    if (creditedTotal.gt(billTotal)) {
      throw new VendorCreditNoteError(
        'CREDIT_NOTE_EXCEEDS_BILL',
        'The credit notes of this bill would total more than the bill',
        { billTotal: billTotal.toFixed(2), creditedTotal: creditedTotal.toFixed(2) },
      );
    }
    return bill;
  }

  /** The approval posting of a credit note: debit item, settlement of the bill, event, tax period, bill status. */
  async post(_tx: DbTransaction, _scope: TxScope, _actor: Actor, _note: BillRow): Promise<void> {
    throw new Error('not implemented');
  }
}
