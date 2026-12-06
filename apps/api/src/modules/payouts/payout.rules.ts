// Pure money and status rules of payouts (P7 unit F11). No I/O, so every rule is cheap to table-test. Money is a
// decimal string: every sum and comparison goes through decimal.js (parseDecimal, roundMoney), never Number().
import { createHash } from 'node:crypto';

import type { PayoutLineInput } from '@bos/contracts';
import { kathmanduDate } from '@bos/locale';
import { moneyToString, parseDecimal, roundMoney } from '@bos/money-rules';
import Decimal from 'decimal.js';

import { PayoutError } from './payout.errors';

/** Request statuses a payout may be recorded or confirmed against. */
export const PAYABLE_REQUEST_STATUSES = ['approved', 'partially_paid'] as const;
/** Payout statuses that hold their amount on a request line (and their bank reference on an account). */
export const LIVE_PAYOUT_STATUSES = ['recorded', 'confirmed'] as const;

export interface RequestLineLeft {
  id: string;
  lineNo: number;
  openItemId: string;
  amount: string;
  /** Sum of lines of OTHER payouts in `recorded` or `confirmed` on this request line. */
  taken: string;
}

export interface CheckedPayoutLine {
  lineNo: number;
  paymentRequestLineId: string;
  openItemId: string;
  amount: string;
}

const zero = new Decimal(0);
const atLeastZero = (value: Decimal) => moneyToString(Decimal.max(value, zero));

/** `amount - taken`, 2 decimals, never below 0.00. */
export function leftOnRequestLine(line: Pick<RequestLineLeft, 'amount' | 'taken'>): string {
  return atLeastZero(parseDecimal(line.amount).minus(parseDecimal(line.taken)));
}

/** Money rules 1.1 to 1.5: each input line pays one line of the payout's own request, once, within what is left. */
export function checkPayoutLines(
  lines: readonly PayoutLineInput[],
  requestLines: readonly RequestLineLeft[],
): CheckedPayoutLine[] {
  const byId = new Map(requestLines.map((l) => [l.id.toLowerCase(), l]));
  const seen = new Set<string>();
  return lines.map((input, index) => {
    const n = index + 1;
    if (input.sourceKind !== 'payment_request_line') {
      throw new PayoutError(
        'PAYOUT_LINES_INVALID',
        `Line ${n}: this unit pays payment request lines only`,
      );
    }
    const key = input.paymentRequestLineId?.toLowerCase();
    const requestLine = key === undefined ? undefined : byId.get(key);
    if (key === undefined || requestLine === undefined) {
      throw new PayoutError(
        'PAYOUT_LINES_INVALID',
        `Line ${n}: not a line of this payment request`,
      );
    }
    if (seen.has(key)) {
      throw new PayoutError(
        'PAYOUT_LINES_INVALID',
        `Line ${n}: this request line is already in the payment`,
      );
    }
    seen.add(key);
    const amount = roundMoney(parseDecimal(input.amount));
    const left = leftOnRequestLine(requestLine);
    if (amount.gt(parseDecimal(left))) {
      throw new PayoutError(
        'PAYOUT_EXCEEDS_REQUEST',
        `Line ${n} pays ${amount.toFixed(2)}, but only ${left} of this request line is left to pay`,
        { paymentRequestLineId: requestLine.id, left },
      );
    }
    return {
      lineNo: n,
      paymentRequestLineId: requestLine.id,
      openItemId: requestLine.openItemId,
      amount: amount.toFixed(2),
    };
  });
}

/** Sum of the line amounts, 2 decimals. */
export function payoutTotal(lines: readonly { amount: string }[]): string {
  return lines.reduce((acc, l) => acc.plus(parseDecimal(l.amount)), zero).toFixed(2);
}

interface RequestPaid {
  totalAmount: string;
  confirmedPaid: string;
  closedShortAmount: string | null;
}

/** paid once confirmed payments plus the closed-short remainder cover the total; partly paid once anything is. */
export function requestStatusAfter(input: RequestPaid): 'approved' | 'partially_paid' | 'paid' {
  const paid = parseDecimal(input.confirmedPaid);
  const covered = paid.plus(parseDecimal(input.closedShortAmount ?? '0'));
  if (covered.gte(parseDecimal(input.totalAmount))) return 'paid';
  return paid.gt(0) ? 'partially_paid' : 'approved';
}

/** paid when nothing is open, partly paid when less than the payable total is open. */
export function billStatusAfter(input: {
  payableTotal: string;
  open: string;
}): 'approved' | 'partially_paid' | 'paid' {
  const open = parseDecimal(input.open);
  if (open.lte(0)) return 'paid';
  return open.lt(parseDecimal(input.payableTotal)) ? 'partially_paid' : 'approved';
}

/** What is still to pay on a request: total less confirmed payments less the closed-short remainder, never below 0. */
export function requestOutstanding(input: RequestPaid): string {
  return atLeastZero(
    parseDecimal(input.totalAmount)
      .minus(parseDecimal(input.confirmedPaid))
      .minus(parseDecimal(input.closedShortAmount ?? '0')),
  );
}

/**
 * What two bank references are compared on (a copy of payments.rules.ts): spaces at either end do not count, a run of
 * spaces counts as one and case does not count.
 */
export function bankReferenceKey(reference: string): string {
  return reference.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The source id of the credit item that offsets a payout's debit item on reversal: a name-based (v5-style) uuid of
 * the payout id, so the item is findable and idempotent (a copy of payments' reversalSourceId with its own prefix).
 */
export function payoutReversalSourceId(payoutId: string): string {
  const hex = createHash('sha1').update(`payout_reversal:${payoutId.toLowerCase()}`).digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** `YYYY-MM-DD` of the Kathmandu day containing `at`. */
export function kathmanduDay(at: Date): string {
  const { y, m, d } = kathmanduDate(at);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The document owner a proof of one payout must have. Default (no handler answer): owner type `payout`, the payment request id. */
export interface PayoutProofOwner {
  ownerType: string;
  ownerId: string;
  /** True only for a run-level salary proof (F32, R-15): one document may then link once to each payout with this same owner. */
  sharedAcrossPayouts?: boolean;
}
export type ProofLinkVerdict = 'link' | 'already_linked' | 'refuse';

const sameOwner = (
  a: { ownerType: string; ownerId: string },
  b: { ownerType: string; ownerId: string },
) => a.ownerType === b.ownerType && a.ownerId.toLowerCase() === b.ownerId.toLowerCase();

/** The proof reuse rule (R-15): an ordinary proof is single-use; a shared one links once per payout of one owner. */
export function proofLinkVerdict(input: {
  /** The owner the target payout's proof must have (`ownerFor(payout)`). */
  expected: PayoutProofOwner;
  /** The proof document's own owner. */
  document: { ownerType: string; ownerId: string };
  /** The document already has a `payout_proofs` row for the target payout. */
  alreadyLinkedHere: boolean;
  /** `ownerFor(...)` of every OTHER payout the document is already linked to (same entity). */
  otherLinkedOwners: readonly { ownerType: string; ownerId: string }[];
}): ProofLinkVerdict {
  const shared = input.expected.sharedAcrossPayouts === true;
  if (!sameOwner(input.document, input.expected)) return 'refuse';
  if (input.alreadyLinkedHere) return shared ? 'already_linked' : 'refuse';
  if (input.otherLinkedOwners.length === 0) return 'link';
  if (!shared) return 'refuse';
  return input.otherLinkedOwners.every((o) => sameOwner(o, input.expected)) ? 'link' : 'refuse';
}
