// Pure rules for advance requests and their payouts.
import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { moneyToString, parseDecimal, roundMoney } from '@bos/money-rules';

/** Order statuses an advance may be requested against: issued and not finished or cancelled. */
export const ADVANCE_PO_STATUSES = [
  'issued',
  'partially_received',
  'fully_received',
  'amendment_pending',
] as const;

/** Request statuses whose amount counts against the order's advance limit. */
export const ADVANCE_COUNTING_STATUSES = [
  'pending_approval',
  'approved',
  'partially_paid',
  'paid',
] as const;

export function advanceLimit(order: { approvedTotal: string; advancePercent: string }): string {
  return moneyToString(
    roundMoney(
      parseDecimal(order.approvedTotal).times(parseDecimal(order.advancePercent)).div(100),
    ),
  );
}

export function advanceLeft(input: { limit: string; used: string }): string {
  const left = parseDecimal(input.limit).minus(parseDecimal(input.used));
  return moneyToString(left.gt(0) ? left : parseDecimal('0'));
}

export function checkAdvanceRequest(input: {
  order: {
    id: string;
    status: string;
    currency: string;
    approvedTotal: string;
    advancePercent: string;
  };
  currency: string;
  amount: string;
  /** Sum of the order's other counted advance requests (each total less any closed-short amount). */
  used: string;
}): void {
  if (!(ADVANCE_PO_STATUSES as readonly string[]).includes(input.order.status)) {
    throw new ConflictException({
      code: 'ADVANCE_ORDER_REQUIRED',
      message: 'An advance needs its purchase order',
      details: { purchaseOrderId: input.order.id, status: input.order.status },
    });
  }
  if (input.currency !== input.order.currency) {
    throw new UnprocessableEntityException({
      code: 'CURRENCY_MISMATCH',
      message: `The purchase order is in ${input.order.currency}, the request in ${input.currency}`,
    });
  }
  const limit = advanceLimit(input.order);
  if (parseDecimal(input.used).plus(parseDecimal(input.amount)).gt(parseDecimal(limit))) {
    throw new ConflictException({
      code: 'ADVANCE_EXCEEDS_ORDER_PERCENT',
      message: 'The advance is more than the share of the order that may be paid in advance',
      details: { purchaseOrderId: input.order.id, advanceLimit: limit, advanceUsed: input.used },
    });
  }
}

export function advanceRequestAmountNpr(amount: string, orderFxRate: string): string {
  return moneyToString(roundMoney(parseDecimal(amount).times(parseDecimal(orderFxRate))));
}

export function checkAdvancePayoutLines(
  lines: readonly {
    sourceKind: string;
    paymentRequestLineId?: string | undefined;
    openItemId?: string | undefined;
    amount: string;
  }[],
  left: string,
):
  | { ok: true; amount: string }
  | { ok: false; code: 'PAYOUT_LINES_INVALID' | 'PAYOUT_EXCEEDS_REQUEST' } {
  if (
    lines.length !== 1 ||
    lines[0]?.sourceKind !== 'advance' ||
    lines[0].paymentRequestLineId !== undefined ||
    lines[0].openItemId !== undefined
  ) {
    return { ok: false, code: 'PAYOUT_LINES_INVALID' };
  }
  const amount = moneyToString(parseDecimal(lines[0].amount));
  if (parseDecimal(amount).gt(parseDecimal(left))) {
    return { ok: false, code: 'PAYOUT_EXCEEDS_REQUEST' };
  }
  return { ok: true, amount };
}

export function isAdvancePayout(lines: readonly { sourceKind: string }[]): boolean {
  return lines.length > 0 && lines.every((line) => line.sourceKind === 'advance');
}
