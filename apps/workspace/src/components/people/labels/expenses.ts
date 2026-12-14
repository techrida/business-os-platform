import type {
  ExpenseClaimStatus,
  ExpenseLimitBasis,
  ExpenseLimitBreachAction,
  ExpensePaymentMethod,
  ExpensePolicyFlag,
  ExpenseHandoffKind,
  ExpenseHandoffStatus,
} from '@bos/contracts';
import { formatMoney } from '@bos/locale';

// Words and tones of the expense screens (P7 H14). Badge has no `danger` tone, so a refusal reads as `error`.

export type ExpenseBadgeTone = 'neutral' | 'info' | 'warning' | 'error' | 'success';

export const EXPENSE_CLAIM_STATUS_LABELS: Readonly<Record<ExpenseClaimStatus, string>> = {
  draft: 'Draft',
  submitted: 'Submitted',
  returned: 'Returned',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  approved: 'Approved',
  settled: 'Settled',
  paid: 'Paid',
};
export const EXPENSE_CLAIM_STATUS_TONES: Readonly<Record<ExpenseClaimStatus, ExpenseBadgeTone>> = {
  draft: 'neutral',
  submitted: 'info',
  returned: 'warning',
  rejected: 'error',
  cancelled: 'neutral',
  approved: 'success',
  settled: 'success',
  paid: 'success',
};
export const EXPENSE_PAYMENT_METHOD_LABELS: Readonly<Record<ExpensePaymentMethod, string>> = {
  cash: 'Cash',
  personal_card: 'My card',
  bank_transfer: 'Bank transfer',
  wallet: 'Wallet',
  company_paid: 'Company paid',
};
export const EXPENSE_POLICY_FLAG_LABELS: Readonly<Record<ExpensePolicyFlag, string>> = {
  receipt_missing: 'Receipt missing',
  over_limit_block: 'Over the limit',
  over_limit_escalate: 'Over the limit: needs Management',
};
export const EXPENSE_LIMIT_BASIS_LABELS: Readonly<Record<ExpenseLimitBasis, string>> = {
  per_claim: 'Per claim',
  per_day: 'Per day',
  per_month: 'Per month',
};
export const EXPENSE_LIMIT_BREACH_LABELS: Readonly<Record<ExpenseLimitBreachAction, string>> = {
  block: 'Block the claim',
  escalate: 'Send to Management',
};
export const EXPENSE_HANDOFF_STATUS_LABELS: Readonly<Record<ExpenseHandoffStatus, string>> = {
  open: 'Waiting for Finance',
  picked: 'Being paid',
  done: 'Paid',
  cancelled: 'Cancelled',
};
export const EXPENSE_HANDOFF_KIND_LABELS: Readonly<Record<ExpenseHandoffKind, string>> = {
  expense_reimbursement: 'Expense reimbursement',
  advance_disbursement: 'Advance payment',
  advance_refund_due: 'Advance refund',
  advance_payroll_recovery: 'Payroll recovery',
};
export const CATEGORY_NAME_TAKEN = 'An active category already has this name.';

/** '12345.5' -> 'NPR 12,345.50' with formatMoney of @bos/locale (as the Finance pages format NPR). */
export function nprText(amount: string): string {
  return formatMoney(amount, 'NPR');
}
