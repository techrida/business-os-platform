// The vendor payee of payouts (P7 unit F11): on confirm it settles the bills the payout's lines pay through the
// subledger and moves the bill and request statuses; on reverse it undoes that. Called by PayoutsService after the
// payout and payment request rows are locked; it takes lock order steps 3 (bills, ascending id) and 4 (open items).
import { canTransitionPaymentRequest } from '@bos/contracts';
import {
  openItemAllocations,
  openItems,
  paymentRequestLines,
  paymentRequests,
  payouts,
  scoped,
  vendorBills,
  type PayoutLineRow,
  type PayoutRow,
} from '@bos/db';
import { moneyToString, parseDecimal } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import { CLAIMING_REQUEST_STATUSES } from '../payables/payment-requests/payment-request.rules';
import { isAdvancePayout } from '../payables/payment-requests/advance.rules';
import {
  billStatusAfter,
  kathmanduDay,
  payoutReversalSourceId,
  requestStatusAfter,
} from './payout.rules';
import { PayoutError } from './payout.errors';
import type { PayoutPayeeHandler } from './payouts.service';

const PAYOUT_SOURCE = 'vendor_payment';

@Injectable()
export class VendorPayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'vendor' as const;

  constructor(private readonly ledger: LedgerService) {}

  async onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    if (isAdvancePayout(lines)) return this.confirmAdvance(tx, scope, actor, payout);
    const vendorId = requireVendor(payout);
    const itemIds = distinct(lines.map((l) => requireItem(l)));
    const items = await tx
      .select({
        id: openItems.id,
        side: openItems.side,
        direction: openItems.direction,
        sourceType: openItems.sourceType,
        sourceId: openItems.sourceId,
      })
      .from(openItems)
      .where(scoped(scope).where(openItems, inArray(openItems.id, itemIds)));
    if (items.length !== itemIds.length)
      throw new Error(`payout ${payout.id}: an open item is missing`);
    for (const item of items) {
      if (
        item.side !== 'payable' ||
        item.direction !== 'credit' ||
        item.sourceType !== 'vendor_bill'
      ) {
        throw new Error(`payout ${payout.id}: open item ${item.id} is not a vendor bill's payable`);
      }
    }
    const billIds = distinct(items.map((i) => i.sourceId));
    const bills = await this.lockBills(tx, scope, billIds);
    await this.ledger.lockForMoneyCommand(tx, scope, [{ rank: 'open_item', ids: itemIds }]);

    for (const bill of bills) {
      if (bill.status !== 'approved' && bill.status !== 'partially_paid') {
        throw new PayoutError(
          'PAYMENT_REQUEST_NOT_PAYABLE',
          `Bill ${bill.number ?? bill.vendorInvoiceNo} is ${bill.status}`,
        );
      }
    }

    const open = await this.ledger.openAmounts(tx, scope, itemIds);
    lines.forEach((line, index) => {
      const itemId = requireItem(line);
      const left = open.get(itemId) ?? '0.00';
      if (parseDecimal(line.amount).gt(parseDecimal(left))) {
        throw new PayoutError(
          'PAYOUT_EXCEEDS_OPEN_ITEM',
          `Line ${index + 1} pays ${line.amount}, but the bill has only ${left} open`,
          { openItemId: itemId, open: left },
        );
      }
    });

    if (payout.amountNpr === null || payout.fxRate === null) {
      throw new Error(`payout ${payout.id}: confirm reached the handler without its NPR snapshot`);
    }
    const npr = payout.currency === 'NPR';
    const { item: debit } = await this.ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'debit',
      partyId: vendorId,
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      currency: payout.currency,
      amount: payout.amount,
      amountNpr: payout.amountNpr,
      fxRate: payout.fxRate,
      fxSource: npr ? null : payout.fxSource,
      fxDate: npr ? null : payout.fxDate,
      documentDate: payout.paidOn,
      accountingDate: payout.paidOn,
    });
    for (const line of lines) {
      await this.ledger.allocate(tx, scope, actor, {
        debitItemId: debit.id,
        creditItemId: requireItem(line),
        amount: line.amount,
        accountingDate: payout.paidOn,
      });
    }
    await this.ledger.recordEvent(tx, scope, actor, {
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      event: 'vendor_payment_made',
      accountingDate: payout.paidOn,
      payload: {
        payoutId: payout.id,
        paidOn: payout.paidOn,
        currency: payout.currency,
        amount: payout.amount,
        amountNpr: payout.amountNpr,
        fxRate: payout.fxRate,
        fromBankAccountId: payout.fromBankAccountId,
        debitItemId: debit.id,
        allocations: lines.map((l) => ({ openItemId: l.openItemId, amount: l.amount })),
        component: 'paid',
      },
    });

    await this.moveBills(tx, scope, bills, items);
    // This payout's row is still `recorded`: add its amount to the confirmed ones by hand.
    await this.moveRequest(tx, scope, payout, { add: payout.amount, clearClosedShort: false });
  }

  async onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    reason: string,
  ): Promise<void> {
    if (isAdvancePayout(lines)) return this.reverseAdvance(tx, scope, actor, payout, reason);
    const vendorId = requireVendor(payout);
    const [debit] = await tx
      .select()
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, PAYOUT_SOURCE), eq(openItems.sourceId, payout.id)),
        ),
      );
    if (debit === undefined) throw new Error(`confirmed payout ${payout.id} has no open item`);

    // Every forward allocation of the debit item that has no reversal yet.
    const forward = await tx
      .select()
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.debitItemId, debit.id),
          isNull(openItemAllocations.reversesAllocationId),
        ),
      )
      .orderBy(asc(openItemAllocations.id));
    const reversed = await tx
      .select({ id: openItemAllocations.reversesAllocationId })
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.debitItemId, debit.id),
        ),
      );
    const alreadyReversed = new Set(reversed.map((r) => r.id).filter((id) => id !== null));
    const live = forward.filter((a) => !alreadyReversed.has(a.id));

    const itemIds = distinct(lines.map((l) => requireItem(l)));
    const items = await tx
      .select({ id: openItems.id, sourceId: openItems.sourceId })
      .from(openItems)
      .where(scoped(scope).where(openItems, inArray(openItems.id, itemIds)));
    const bills = await this.lockBills(tx, scope, distinct(items.map((i) => i.sourceId)));
    // R-89: a closed-short request re-opens only if its restored claim still fits every item it claims. Its items
    // are locked in the same one ascending step as the payout's, the step a request submit or approval takes, so no
    // competing claim can slip in between the check and the commit.
    const reopenItems = await this.closedShortItems(tx, scope, payout);
    await this.ledger.lockForMoneyCommand(tx, scope, [
      {
        rank: 'open_item',
        ids: distinct([debit.id, ...live.map((a) => a.creditItemId), ...reopenItems]),
      },
    ]);
    const now = new Date();
    const accountingDate = kathmanduDay(now);
    for (const allocation of live) {
      await this.ledger.reverseAllocation(tx, scope, actor, {
        allocationId: allocation.id,
        reason,
        accountingDate,
      });
    }

    const { item: offset } = await this.ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'credit',
      partyId: vendorId,
      sourceType: PAYOUT_SOURCE,
      sourceId: payoutReversalSourceId(payout.id),
      currency: debit.currency,
      amount: debit.amount,
      amountNpr: debit.amountNpr,
      fxRate: debit.fxRate,
      fxSource: debit.fxSource,
      fxDate: debit.fxDate,
      documentDate: accountingDate,
      accountingDate,
    });
    await this.ledger.allocate(tx, scope, actor, {
      debitItemId: debit.id,
      creditItemId: offset.id,
      amount: debit.amount,
      accountingDate,
    });
    if (payout.fxRate === null) throw new Error(`confirmed payout ${payout.id} has no rate`);
    await this.ledger.recordPosting(tx, scope, actor, {
      eventType: 'finance.vendor_payment.reversed',
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      accountingDate,
      documentDate: payout.paidOn,
      documentNumber: payout.number ?? undefined,
      currency: payout.currency,
      fxRate: payout.fxRate,
      ...(payout.fxSource !== null ? { fxSource: payout.fxSource } : {}),
      ...(payout.fxDate !== null ? { fxDate: payout.fxDate } : {}),
      party: { kind: 'vendor', id: vendorId },
      components: [],
      reverses: {
        sourceType: PAYOUT_SOURCE,
        sourceId: payout.id,
        eventType: 'vendor_payment_made',
      },
    });

    await this.moveBills(tx, scope, bills, items);
    if (reopenItems.length > 0) await this.assertReopenFits(tx, scope, payout, reopenItems);
    await this.moveRequest(tx, scope, payout, { add: '0', clearClosedShort: true });
  }

  private async confirmAdvance(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
  ): Promise<void> {
    const vendorId = requireVendor(payout);
    if (payout.amountNpr === null || payout.fxRate === null) {
      throw new Error(`payout ${payout.id}: confirm reached the handler without its NPR snapshot`);
    }
    const npr = payout.currency === 'NPR';
    const { item: debit } = await this.ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'debit',
      partyId: vendorId,
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      currency: payout.currency,
      amount: payout.amount,
      amountNpr: payout.amountNpr,
      fxRate: payout.fxRate,
      fxSource: npr ? null : payout.fxSource,
      fxDate: npr ? null : payout.fxDate,
      documentDate: payout.paidOn,
      accountingDate: payout.paidOn,
    });
    await this.ledger.recordEvent(tx, scope, actor, {
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      event: 'vendor_payment_made',
      accountingDate: payout.paidOn,
      payload: {
        payoutId: payout.id,
        paidOn: payout.paidOn,
        currency: payout.currency,
        amount: payout.amount,
        amountNpr: payout.amountNpr,
        fxRate: payout.fxRate,
        fromBankAccountId: payout.fromBankAccountId,
        debitItemId: debit.id,
        allocations: [],
        component: 'paid',
      },
    });
    await this.moveRequest(tx, scope, payout, { add: payout.amount, clearClosedShort: false });
  }

  private async reverseAdvance(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    reason: string,
  ): Promise<void> {
    const vendorId = requireVendor(payout);
    const [debit] = await tx
      .select()
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, PAYOUT_SOURCE), eq(openItems.sourceId, payout.id)),
        ),
      );
    if (debit === undefined) throw new Error(`confirmed payout ${payout.id} has no open item`);

    const forward = await tx
      .select()
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.debitItemId, debit.id),
          isNull(openItemAllocations.reversesAllocationId),
        ),
      )
      .orderBy(asc(openItemAllocations.id));
    const reversed = await tx
      .select({ id: openItemAllocations.reversesAllocationId })
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.debitItemId, debit.id),
        ),
      );
    const alreadyReversed = new Set(reversed.map((r) => r.id).filter((id) => id !== null));
    const live = forward.filter((allocation) => !alreadyReversed.has(allocation.id));
    const creditItemIds = distinct(live.map((allocation) => allocation.creditItemId));
    const allocationItems =
      creditItemIds.length === 0
        ? []
        : await tx
            .select({
              id: openItems.id,
              sourceType: openItems.sourceType,
              sourceId: openItems.sourceId,
            })
            .from(openItems)
            .where(scoped(scope).where(openItems, inArray(openItems.id, creditItemIds)));
    const billItems = allocationItems.filter((item) => item.sourceType === 'vendor_bill');
    const bills = await this.lockBills(tx, scope, distinct(billItems.map((item) => item.sourceId)));
    const reopenItems = await this.closedShortItems(tx, scope, payout);
    const itemIds = distinct([debit.id, ...creditItemIds, ...reopenItems]);
    await this.ledger.lockForMoneyCommand(tx, scope, [{ rank: 'open_item', ids: itemIds }]);

    const accountingDate = kathmanduDay(new Date());
    for (const allocation of live) {
      await this.ledger.reverseAllocation(tx, scope, actor, {
        allocationId: allocation.id,
        reason,
        accountingDate,
      });
    }
    const { item: offset } = await this.ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'credit',
      partyId: vendorId,
      sourceType: PAYOUT_SOURCE,
      sourceId: payoutReversalSourceId(payout.id),
      currency: debit.currency,
      amount: debit.amount,
      amountNpr: debit.amountNpr,
      fxRate: debit.fxRate,
      fxSource: debit.fxSource,
      fxDate: debit.fxDate,
      documentDate: accountingDate,
      accountingDate,
    });
    await this.ledger.allocate(tx, scope, actor, {
      debitItemId: debit.id,
      creditItemId: offset.id,
      amount: debit.amount,
      accountingDate,
    });
    if (payout.fxRate === null) throw new Error(`confirmed payout ${payout.id} has no rate`);
    await this.ledger.recordPosting(tx, scope, actor, {
      eventType: 'finance.vendor_payment.reversed',
      sourceType: PAYOUT_SOURCE,
      sourceId: payout.id,
      accountingDate,
      documentDate: payout.paidOn,
      documentNumber: payout.number ?? undefined,
      currency: payout.currency,
      fxRate: payout.fxRate,
      ...(payout.fxSource !== null ? { fxSource: payout.fxSource } : {}),
      ...(payout.fxDate !== null ? { fxDate: payout.fxDate } : {}),
      party: { kind: 'vendor', id: vendorId },
      components: [],
      reverses: {
        sourceType: PAYOUT_SOURCE,
        sourceId: payout.id,
        eventType: 'vendor_payment_made',
      },
    });
    await this.moveBills(tx, scope, bills, billItems);
    if (reopenItems.length > 0) await this.assertReopenFits(tx, scope, payout, reopenItems);
    await this.moveRequest(tx, scope, payout, { add: '0', clearClosedShort: true });
  }

  /** The open items the payout's request claims, when the request is closed short (it re-opens on reversal). */
  private async closedShortItems(
    tx: DbTransaction,
    scope: TxScope,
    payout: PayoutRow,
  ): Promise<string[]> {
    if (payout.paymentRequestId === null) return [];
    const [request] = await tx
      .select({ closedShortAmount: paymentRequests.closedShortAmount })
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, payout.paymentRequestId)));
    if (request?.closedShortAmount == null) return [];
    const lines = await tx
      .select({ openItemId: paymentRequestLines.openItemId })
      .from(paymentRequestLines)
      .where(
        scoped(scope).where(
          paymentRequestLines,
          eq(paymentRequestLines.paymentRequestId, payout.paymentRequestId),
        ),
      );
    return distinct(lines.map((l) => l.openItemId));
  }

  /**
   * R-89: after the reversal, the re-opened request's claim on each item (each line less the confirmed payouts on it,
   * this payout no longer counted) plus every other live request's claim must fit the item's open amount; else 409
   * PAYOUT_REVERSAL_OVERCLAIMS naming the competing requests.
   */
  private async assertReopenFits(
    tx: DbTransaction,
    scope: TxScope,
    payout: PayoutRow,
    itemIds: string[],
  ): Promise<void> {
    const requestId = payout.paymentRequestId ?? '';
    const paidOnLine = sql<string>`coalesce((
      SELECT sum(pl.amount) FROM app.payout_lines pl
      JOIN app.payouts p ON p.tenant_id = pl.tenant_id AND p.organization_id = pl.organization_id
        AND p.id = pl.payout_id
      WHERE pl.tenant_id = app.payment_request_lines.tenant_id
        AND pl.organization_id = app.payment_request_lines.organization_id
        AND pl.payment_request_line_id = app.payment_request_lines.id
        AND p.status = 'confirmed'
        AND p.id <> ${payout.id}
    ), 0)`;
    const claims = await tx
      .select({
        openItemId: paymentRequestLines.openItemId,
        requestId: paymentRequests.id,
        number: paymentRequests.number,
        claimed: sql<string>`sum(${paymentRequestLines.amount} - ${paidOnLine})::text`,
      })
      .from(paymentRequestLines)
      .innerJoin(
        paymentRequests,
        and(
          eq(paymentRequests.tenantId, paymentRequestLines.tenantId),
          eq(paymentRequests.organizationId, paymentRequestLines.organizationId),
          eq(paymentRequests.id, paymentRequestLines.paymentRequestId),
        ),
      )
      .where(
        scoped(scope).where(
          paymentRequestLines,
          and(
            inArray(paymentRequestLines.openItemId, itemIds),
            or(
              eq(paymentRequests.id, requestId),
              inArray(paymentRequests.status, [...CLAIMING_REQUEST_STATUSES]),
            ),
          ),
        ),
      )
      .groupBy(paymentRequestLines.openItemId, paymentRequests.id, paymentRequests.number);
    const open = await this.ledger.openAmounts(tx, scope, itemIds);
    for (const itemId of itemIds) {
      const onItem = claims.filter((c) => c.openItemId === itemId);
      const total = onItem.reduce((acc, c) => acc.plus(parseDecimal(c.claimed)), parseDecimal('0'));
      const openAmount = parseDecimal(open.get(itemId) ?? '0.00');
      if (total.lte(openAmount)) continue;
      const restored = onItem
        .filter((c) => c.requestId === requestId)
        .reduce((acc, c) => acc.plus(parseDecimal(c.claimed)), parseDecimal('0'));
      // What this request could claim again: the open amount after the reversal less the other live claims.
      const free = openAmount.minus(total.minus(restored));
      const freeShown = free.gt(0) ? free : parseDecimal('0');
      // What it released may be claimed by a live request or already paid on one, so both are named.
      const others = await this.holdersOf(tx, scope, itemId, requestId);
      throw new PayoutError(
        'PAYOUT_REVERSAL_OVERCLAIMS',
        `Reversing this payment would re-open its request with ${moneyToString(restored)} to pay on this bill, but only ${moneyToString(freeShown)} of the bill is free` +
          (others.length > 0 ? `; the rest is claimed or paid by ${others.join(', ')}.` : '.'),
        {
          openItemId: itemId,
          requestNumbers: others.join(','),
          restoredClaim: moneyToString(restored),
          openAmount: moneyToString(openAmount),
          freeAmount: moneyToString(freeShown),
        },
      );
    }
  }

  /** The other requests that claim or have paid part of an item: the ones a refused reversal names. */
  private async holdersOf(
    tx: DbTransaction,
    scope: TxScope,
    itemId: string,
    requestId: string,
  ): Promise<string[]> {
    const rows = await tx
      .selectDistinct({ id: paymentRequests.id, number: paymentRequests.number })
      .from(paymentRequestLines)
      .innerJoin(
        paymentRequests,
        and(
          eq(paymentRequests.tenantId, paymentRequestLines.tenantId),
          eq(paymentRequests.organizationId, paymentRequestLines.organizationId),
          eq(paymentRequests.id, paymentRequestLines.paymentRequestId),
        ),
      )
      .where(
        scoped(scope).where(
          paymentRequestLines,
          and(
            eq(paymentRequestLines.openItemId, itemId),
            ne(paymentRequests.id, requestId),
            // A live claim on this item, or a confirmed payment of it: a request closed short after paying another
            // bill holds nothing here.
            or(
              inArray(paymentRequests.status, [...CLAIMING_REQUEST_STATUSES]),
              sql`EXISTS (
                SELECT 1 FROM app.payout_lines pl
                JOIN app.payouts p ON p.tenant_id = pl.tenant_id AND p.organization_id = pl.organization_id
                  AND p.id = pl.payout_id
                WHERE pl.tenant_id = app.payment_request_lines.tenant_id
                  AND pl.organization_id = app.payment_request_lines.organization_id
                  AND pl.payment_request_line_id = app.payment_request_lines.id
                  AND p.status = 'confirmed'
              )`,
            ),
          ),
        ),
      );
    return rows.map((r) => r.number ?? r.id).sort();
  }

  /** Lock order step 3: the bills, ascending id, FOR UPDATE, in one statement. */
  private lockBills(tx: DbTransaction, scope: TxScope, billIds: string[]) {
    return tx
      .select({
        id: vendorBills.id,
        number: vendorBills.number,
        vendorInvoiceNo: vendorBills.vendorInvoiceNo,
        status: vendorBills.status,
        payableTotal: vendorBills.payableTotal,
      })
      .from(vendorBills)
      .where(scoped(scope).where(vendorBills, inArray(vendorBills.id, billIds)))
      .orderBy(asc(vendorBills.id))
      .for('update');
  }

  /** Each bill's status from its item's open amount now. */
  private async moveBills(
    tx: DbTransaction,
    scope: TxScope,
    bills: { id: string; status: string; payableTotal: string }[],
    items: { id: string; sourceId: string }[],
  ): Promise<void> {
    const open = await this.ledger.openAmounts(
      tx,
      scope,
      items.map((i) => i.id),
    );
    for (const bill of bills) {
      const item = items.find((i) => i.sourceId === bill.id);
      if (item === undefined) continue;
      const next = billStatusAfter({
        payableTotal: bill.payableTotal,
        open: open.get(item.id) ?? '0.00',
      });
      if (next === bill.status) continue;
      await tx
        .update(vendorBills)
        .set({ status: next, version: sql`${vendorBills.version} + 1`, updatedAt: new Date() })
        .where(scoped(scope).where(vendorBills, eq(vendorBills.id, bill.id)));
    }
  }

  /**
   * The request's status from its confirmed payouts. On confirm `add` is this payout's amount (its row is still
   * `recorded`); on reverse this payout is excluded and a closed-short remainder is cleared (the request re-opens).
   */
  private async moveRequest(
    tx: DbTransaction,
    scope: TxScope,
    payout: PayoutRow,
    change: { add: string; clearClosedShort: boolean },
  ): Promise<void> {
    if (payout.paymentRequestId === null) return;
    const [request] = await tx
      .select({
        id: paymentRequests.id,
        status: paymentRequests.status,
        totalAmount: paymentRequests.totalAmount,
        closedShortAmount: paymentRequests.closedShortAmount,
      })
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, payout.paymentRequestId)));
    if (request === undefined)
      throw new Error(`payout ${payout.id}: its payment request is missing`);
    const [paid] = await tx
      .select({ sum: sql<string>`coalesce(sum(${payouts.amount}), 0)::text` })
      .from(payouts)
      .where(
        scoped(scope).where(
          payouts,
          and(
            eq(payouts.paymentRequestId, request.id),
            eq(payouts.status, 'confirmed'),
            ne(payouts.id, payout.id),
          ),
        ),
      );
    const confirmedPaid = parseDecimal(paid?.sum ?? '0')
      .plus(parseDecimal(change.add))
      .toFixed(2);
    const clear = change.clearClosedShort && request.closedShortAmount !== null;
    const from = request.status;
    const next = requestStatusAfter({
      totalAmount: request.totalAmount,
      confirmedPaid,
      closedShortAmount: clear ? null : request.closedShortAmount,
    });
    if (next === from && !clear) return;
    if (next !== from && !canTransitionPaymentRequest(from, next)) {
      throw new Error(`payment request ${request.id} cannot move from ${from} to ${next}`);
    }
    await tx
      .update(paymentRequests)
      .set({
        status: next,
        ...(clear
          ? {
              closedShortAmount: null,
              closedShortReason: null,
              closedShortBy: null,
              closedShortAt: null,
            }
          : {}),
        version: sql`${paymentRequests.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, request.id)));
  }
}

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function requireItem(line: PayoutLineRow): string {
  if (line.openItemId === null) throw new Error(`payout line ${line.id} has no open item`);
  return line.openItemId;
}

function requireVendor(payout: PayoutRow): string {
  if (payout.vendorId === null) throw new Error(`vendor payout ${payout.id} has no vendor`);
  return payout.vendorId;
}
