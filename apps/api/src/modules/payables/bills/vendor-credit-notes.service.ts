import type { PostingEventV2 } from '@bos/contracts';
import {
  openItemAllocations,
  openItems,
  scoped,
  taxCodes,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import { Dec, parseDecimal } from '@bos/money-rules';
import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq, ne, notInArray, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { billComponentAmounts } from '../../gl/loaders/bill-npr';
import { LedgerService } from '../../ledger/ledger.service';
import { billStatusAfter } from '../../payouts/payout.rules';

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
    super({ code, message, ...(details ? { details } : {}) }, VENDOR_CREDIT_NOTE_ERROR_CODES[code]);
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
            ...(input.excludeNoteId === undefined ? [] : [ne(vendorBills.id, input.excludeNoteId)]),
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
  async post(tx: DbTransaction, scope: TxScope, actor: Actor, note: BillRow): Promise<void> {
    const bill = await this.creditedBill(
      tx,
      scope,
      {
        vendorId: note.vendorId,
        currency: note.currency,
        creditsBillId: note.creditsBillId!,
        gross: parseDecimal(note.netTotal).plus(note.vatTotal),
        excludeNoteId: note.id,
      },
      'update',
    );
    const [billItem] = await tx
      .select()
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.id)),
        ),
      );
    if (billItem === undefined) throw new Error(`bill ${bill.id} has no payable item`);
    await this.ledger.lockForMoneyCommand(tx, scope, [{ rank: 'open_item', ids: [billItem.id] }]);

    const { item } = await this.ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'debit',
      partyId: note.vendorId,
      sourceType: 'vendor_credit_note',
      sourceId: note.id,
      currency: note.currency,
      amount: note.payableTotal,
      amountNpr: note.payableTotalNpr,
      fxRate: note.fxRate,
      fxSource: note.fxSource,
      fxDate: note.fxDate,
      documentDate: note.invoiceDate,
      dueDate: null,
      accountingDate: note.invoiceDate,
    });

    const [already] = await tx
      .select({ id: openItemAllocations.id })
      .from(openItemAllocations)
      .where(scoped(scope).where(openItemAllocations, eq(openItemAllocations.debitItemId, item.id)))
      .limit(1);
    if (already === undefined) {
      const open =
        (await this.ledger.openAmounts(tx, scope, [billItem.id])).get(billItem.id) ?? '0';
      const amount = Dec.min(parseDecimal(open), parseDecimal(note.payableTotal));
      if (amount.gt(0)) {
        await this.ledger.allocate(tx, scope, actor, {
          debitItemId: item.id,
          creditItemId: billItem.id,
          amount: amount.toFixed(2),
          accountingDate: note.invoiceDate,
        });
      }
    }

    const lines = await tx
      .select({
        lineId: vendorBillLines.id,
        accountId: vendorBillLines.accountId,
        projectId: vendorBillLines.projectId,
        costCenterId: vendorBillLines.costCenterId,
        taxCodeId: vendorBillLines.taxCodeId,
        withholdingCodeId: vendorBillLines.withholdingCodeId,
        net: vendorBillLines.netAmount,
        vat: vendorBillLines.vatAmount,
        creditable: taxCodes.creditable,
        tds: vendorBillLines.tdsAmount,
      })
      .from(vendorBillLines)
      .innerJoin(
        taxCodes,
        and(
          eq(taxCodes.tenantId, vendorBillLines.tenantId),
          eq(taxCodes.id, vendorBillLines.taxCodeId),
        ),
      )
      .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, note.id)))
      .orderBy(asc(vendorBillLines.lineNo));

    const amounts = billComponentAmounts({
      currency: note.currency,
      fxRate: note.fxRate,
      payableTotalNpr: note.payableTotalNpr,
      tdsTotal: note.tdsTotal,
      lines,
    });

    const components: PostingEventV2['components'] = [];
    for (const row of amounts) {
      const dims = {
        openItemId: item.id,
        taxCodeId: row.line.taxCodeId,
        ...(row.line.projectId ? { projectId: row.line.projectId } : {}),
        ...(row.line.costCenterId ? { costCenterId: row.line.costCenterId } : {}),
      };
      if (row.expense.gt(0)) {
        components.push({
          key: 'expense',
          amount: row.expense.toFixed(2),
          amountNpr: row.expenseNpr.toFixed(2),
          ...(row.line.accountId === null
            ? {}
            : { link: { ownerType: 'expense_account', ownerId: row.line.accountId } }),
          dims,
        });
      }
      if (row.vatInput.gt(0)) {
        components.push({
          key: 'vat_input',
          amount: row.vatInput.toFixed(2),
          amountNpr: row.vatInputNpr.toFixed(2),
          dims: { openItemId: item.id, taxCodeId: row.line.taxCodeId },
        });
      }
      if (row.tds.gt(0)) {
        components.push({
          key: 'tds',
          amount: row.tds.toFixed(2),
          amountNpr: row.tdsNpr.toFixed(2),
          dims: {
            openItemId: item.id,
            ...(row.line.withholdingCodeId
              ? { withholdingCodeId: row.line.withholdingCodeId }
              : {}),
          },
        });
      }
    }

    const { accountingDate } = await this.ledger.recordPosting(tx, scope, actor, {
      eventType: 'finance.vendor_credit_note.posted',
      sourceType: 'vendor_credit_note',
      sourceId: note.id,
      accountingDate: note.invoiceDate,
      documentDate: note.invoiceDate,
      ...(note.number === null ? {} : { documentNumber: note.number }),
      currency: note.currency,
      fxRate: note.fxRate,
      fxSource: note.fxSource,
      fxDate: note.fxDate,
      party: { kind: 'vendor', id: note.vendorId },
      components,
    });

    await tx
      .update(vendorBills)
      .set({ taxPeriodDate: accountingDate })
      .where(scoped(scope).where(vendorBills, eq(vendorBills.id, note.id)));

    const openAfter =
      (await this.ledger.openAmounts(tx, scope, [billItem.id])).get(billItem.id) ?? '0';
    const next = billStatusAfter({ payableTotal: bill.payableTotal, open: openAfter });
    if (next !== bill.status) {
      await tx
        .update(vendorBills)
        .set({ status: next, version: sql`${vendorBills.version} + 1`, updatedAt: new Date() })
        .where(scoped(scope).where(vendorBills, eq(vendorBills.id, bill.id)));
    }
  }
}
