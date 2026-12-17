// Rule set version 1 ("example" until an adviser signs it off): one rule row per journal line a component writes,
// for the ten as-built events and every Finance event of names/finance/keys.md 7a and 7b. Dr and Cr come from that
// table. A rule with a condition writes its line only when the condition holds against the component's facts.
// Other lanes' events are in other-lanes.ts (F35).
import type { Condition, PostingDimensionKey, PostingRuleInput } from '@bos/contracts';

import { OTHER_LANE_POSTING_RULES } from './other-lanes';

type Side = PostingRuleInput['side'];

/** Control-account lines carry the party and the open item, so T3 to T5 can compare per customer and vendor. */
const CONTROL: PostingDimensionKey[] = ['party', 'openItemId'];
const EXPENSE_DIMS: PostingDimensionKey[] = ['projectId', 'costCenterId', 'taxCodeId'];
const PAYROLL_DIMS: PostingDimensionKey[] = ['costCenterId', 'departmentId', 'projectId'];

// hasLink is tested first: evaluate() throws on a missing fact, and `all` stops at the first false.
const BANK: Condition = {
  all: [
    { field: 'hasLink', op: 'eq', value: true },
    { field: 'linkOwnerType', op: 'eq', value: 'company_bank_account' },
  ],
};
const CASH: Condition = {
  all: [
    { field: 'hasLink', op: 'eq', value: true },
    { field: 'linkOwnerType', op: 'eq', value: 'cash_account' },
  ],
};
const NO_LINK: Condition = { field: 'hasLink', op: 'eq', value: false };

function role(
  eventType: string,
  componentKey: string,
  lineNo: number,
  side: Side,
  roleKey: NonNullable<PostingRuleInput['roleKey']>,
  carryDimensions: PostingDimensionKey[] = [],
  condition?: Condition,
): PostingRuleInput {
  return {
    eventType,
    componentKey,
    lineNo,
    side,
    accountSource: 'role',
    roleKey,
    carryDimensions,
    ...(condition === undefined ? {} : { condition }),
  };
}

function link(
  eventType: string,
  componentKey: string,
  lineNo: number,
  side: Side,
  linkPurpose: string,
  carryDimensions: PostingDimensionKey[] = [],
  condition?: Condition,
): PostingRuleInput {
  return {
    eventType,
    componentKey,
    lineNo,
    side,
    accountSource: 'link',
    linkPurpose,
    carryDimensions,
    ...(condition === undefined ? {} : { condition }),
  };
}

/** The two rows of "link bank or cash" (keys.md 7, "Bank or cash link"). */
function bankOrCash(
  eventType: string,
  componentKey: string,
  firstLineNo: number,
  side: Side,
): PostingRuleInput[] {
  return [
    link(eventType, componentKey, firstLineNo, side, 'bank', [], BANK),
    link(eventType, componentKey, firstLineNo + 1, side, 'cash', [], CASH),
  ];
}

const SALES_DOC = (eventType: string): PostingRuleInput[] => [
  role(eventType, 'goods_net', 1, 'debit', 'ar_control', CONTROL),
  role(eventType, 'goods_net', 2, 'credit', 'revenue_goods'),
  role(eventType, 'services_net', 1, 'debit', 'ar_control', CONTROL),
  role(eventType, 'services_net', 2, 'credit', 'revenue_services'),
  role(eventType, 'vat', 1, 'debit', 'ar_control', CONTROL),
  role(eventType, 'vat', 2, 'credit', 'vat_output'),
];

const VENDOR_CREDIT = (eventType: string): PostingRuleInput[] => [
  role(eventType, 'expense', 1, 'debit', 'vendor_advances', CONTROL),
  link(eventType, 'expense', 2, 'credit', 'expense', EXPENSE_DIMS),
  role(eventType, 'grni_clearing', 1, 'debit', 'vendor_advances', CONTROL),
  role(eventType, 'grni_clearing', 2, 'credit', 'grni'),
  role(eventType, 'vat_input', 1, 'debit', 'vendor_advances', CONTROL),
  role(eventType, 'vat_input', 2, 'credit', 'vat_input', ['taxCodeId']),
  role(eventType, 'tds', 1, 'debit', 'tds_payable', ['withholdingCodeId']),
  role(eventType, 'tds', 2, 'credit', 'vendor_advances', CONTROL),
];

export const DEFAULT_POSTING_RULES: readonly PostingRuleInput[] = [
  // 7a. The ten as-built events
  ...SALES_DOC('invoice_issued'),
  ...SALES_DOC('debit_note_issued'),
  role('credit_note_issued', 'goods_net', 1, 'debit', 'revenue_goods'),
  role('credit_note_issued', 'goods_net', 2, 'credit', 'customer_advances', CONTROL),
  role('credit_note_issued', 'services_net', 1, 'debit', 'revenue_services'),
  role('credit_note_issued', 'services_net', 2, 'credit', 'customer_advances', CONTROL),
  role('credit_note_issued', 'vat', 1, 'debit', 'vat_output'),
  role('credit_note_issued', 'vat', 2, 'credit', 'customer_advances', CONTROL),
  ...bankOrCash('payment_verified', 'cash', 1, 'debit'),
  role('payment_verified', 'cash', 3, 'debit', 'bank_unassigned', [], NO_LINK),
  role('payment_verified', 'cash', 4, 'credit', 'customer_advances', CONTROL),
  role('payment_verified', 'tds_withheld', 1, 'debit', 'tds_receivable', ['withholdingCodeId']),
  role('payment_verified', 'tds_withheld', 2, 'credit', 'customer_advances', CONTROL),
  role('allocation', 'ar_advance_applied', 1, 'debit', 'customer_advances', CONTROL),
  role('allocation', 'ar_settled', 1, 'credit', 'ar_control', CONTROL),
  role('allocation', 'ap_settled', 1, 'debit', 'ap_control', CONTROL),
  role('allocation', 'ap_advance_applied', 1, 'credit', 'vendor_advances', CONTROL),
  role('allocation', 'fx_loss', 1, 'debit', 'fx_realized'),
  role('allocation', 'fx_gain', 1, 'credit', 'fx_realized'),
  link('vendor_bill_posted', 'expense', 1, 'debit', 'expense', EXPENSE_DIMS),
  role('vendor_bill_posted', 'expense', 2, 'credit', 'ap_control', CONTROL),
  role('vendor_bill_posted', 'grni_clearing', 1, 'debit', 'grni'),
  role('vendor_bill_posted', 'grni_clearing', 2, 'credit', 'ap_control', CONTROL),
  role('vendor_bill_posted', 'vat_input', 1, 'debit', 'vat_input', ['taxCodeId']),
  role('vendor_bill_posted', 'vat_input', 2, 'credit', 'ap_control', CONTROL),
  role('vendor_bill_posted', 'tds', 1, 'debit', 'ap_control', CONTROL),
  role('vendor_bill_posted', 'tds', 2, 'credit', 'tds_payable', ['withholdingCodeId']),
  ...VENDOR_CREDIT('vendor_debit_note_issued'),
  role('vendor_payment_made', 'paid', 1, 'debit', 'vendor_advances', CONTROL),
  ...bankOrCash('vendor_payment_made', 'paid', 2, 'credit'),

  // 7b. Finance's new events
  ...VENDOR_CREDIT('finance.vendor_credit_note.posted'),
  role('finance.employee_payout.confirmed', 'reimbursement', 1, 'debit', 'employee_payable', [
    'employeeId',
  ]),
  ...bankOrCash('finance.employee_payout.confirmed', 'reimbursement', 2, 'credit'),
  role('finance.employee_payout.confirmed', 'advance', 1, 'debit', 'employee_advances', [
    'employeeId',
  ]),
  ...bankOrCash('finance.employee_payout.confirmed', 'advance', 2, 'credit'),
  role('finance.employee_payout.confirmed', 'salary', 1, 'debit', 'salary_payable'),
  ...bankOrCash('finance.employee_payout.confirmed', 'salary', 2, 'credit'),
  ...bankOrCash('finance.employee_refund.confirmed', 'refund', 1, 'debit'),
  role('finance.employee_refund.confirmed', 'refund', 3, 'credit', 'employee_advances', [
    'employeeId',
  ]),
  role('finance.tax_payment.confirmed', 'vat', 1, 'debit', 'vat_settlement'),
  ...bankOrCash('finance.tax_payment.confirmed', 'vat', 2, 'credit'),
  role('finance.tax_payment.confirmed', 'tds', 1, 'debit', 'tds_payable', ['withholdingCodeId']),
  ...bankOrCash('finance.tax_payment.confirmed', 'tds', 2, 'credit'),
  link('finance.payroll_run.locked', 'earning', 1, 'debit', 'expense', PAYROLL_DIMS),
  link('finance.payroll_run.locked', 'employer_contribution', 1, 'debit', 'expense', PAYROLL_DIMS),
  link('finance.payroll_run.locked', 'employer_contribution', 2, 'credit', 'liability'),
  link('finance.payroll_run.locked', 'deduction', 1, 'credit', 'liability'),
  role('finance.payroll_run.locked', 'advance_recovery', 1, 'credit', 'employee_advances'),
  role('finance.payroll_run.locked', 'net_pay', 1, 'credit', 'salary_payable'),
  ...bankOrCash('finance.bank_entry.confirmed', 'transfer_out', 1, 'credit'),
  ...bankOrCash('finance.bank_entry.confirmed', 'transfer_in', 1, 'debit'),
  role('finance.bank_entry.confirmed', 'bank_charge', 1, 'debit', 'bank_charges'),
  link('finance.bank_entry.confirmed', 'bank_charge', 2, 'credit', 'bank'),
  link('finance.bank_entry.confirmed', 'interest', 1, 'debit', 'bank'),
  role('finance.bank_entry.confirmed', 'interest', 2, 'credit', 'interest_income'),
  ...bankOrCash('finance.receipt.deposit_assigned', 'deposit', 1, 'debit'),
  role('finance.receipt.deposit_assigned', 'deposit', 3, 'credit', 'bank_unassigned'),
  role('finance.tax_return.filed', 'output_vat', 1, 'debit', 'vat_output'),
  role('finance.tax_return.filed', 'output_vat', 2, 'credit', 'vat_settlement'),
  role('finance.tax_return.filed', 'input_vat', 1, 'debit', 'vat_settlement'),
  role('finance.tax_return.filed', 'input_vat', 2, 'credit', 'vat_input'),
  role('finance.fx_revaluation.posted', 'ar_gain', 1, 'debit', 'ar_control', CONTROL),
  role('finance.fx_revaluation.posted', 'ar_gain', 2, 'credit', 'fx_unrealized'),
  role('finance.fx_revaluation.posted', 'ar_loss', 1, 'debit', 'fx_unrealized'),
  role('finance.fx_revaluation.posted', 'ar_loss', 2, 'credit', 'ar_control', CONTROL),
  role('finance.fx_revaluation.posted', 'ap_gain', 1, 'debit', 'ap_control', CONTROL),
  role('finance.fx_revaluation.posted', 'ap_gain', 2, 'credit', 'fx_unrealized'),
  role('finance.fx_revaluation.posted', 'ap_loss', 1, 'debit', 'fx_unrealized'),
  role('finance.fx_revaluation.posted', 'ap_loss', 2, 'credit', 'ap_control', CONTROL),
  link('finance.fx_revaluation.posted', 'bank_gain', 1, 'debit', 'bank'),
  role('finance.fx_revaluation.posted', 'bank_gain', 2, 'credit', 'fx_unrealized'),
  role('finance.fx_revaluation.posted', 'bank_loss', 1, 'debit', 'fx_unrealized'),
  link('finance.fx_revaluation.posted', 'bank_loss', 2, 'credit', 'bank'),
  link('finance.depreciation.posted', 'depreciation', 1, 'debit', 'depreciation_expense', [
    'costCenterId',
    'assetId',
  ]),
  link('finance.depreciation.posted', 'depreciation', 2, 'credit', 'accumulated_depreciation', [
    'assetId',
  ]),
  link('finance.asset.disposed', 'cost', 1, 'credit', 'cost', ['assetId']),
  link('finance.asset.disposed', 'accumulated', 1, 'debit', 'accumulated_depreciation', [
    'assetId',
  ]),
  ...bankOrCash('finance.asset.disposed', 'proceeds', 1, 'debit'),
  role('finance.asset.disposed', 'gain', 1, 'credit', 'asset_disposal'),
  role('finance.asset.disposed', 'loss', 1, 'debit', 'asset_disposal'),
  link('finance.manual_journal.posted', 'debit_line', 1, 'debit', 'self', [
    'party',
    'projectId',
    'costCenterId',
    'departmentId',
  ]),
  link('finance.manual_journal.posted', 'credit_line', 1, 'credit', 'self', [
    'party',
    'projectId',
    'costCenterId',
    'departmentId',
  ]),
  role('finance.opening_item.recorded', 'opening_receivable', 1, 'debit', 'ar_control', CONTROL),
  role(
    'finance.opening_item.recorded',
    'opening_receivable',
    2,
    'credit',
    'opening_balance_equity',
  ),
  role('finance.opening_item.recorded', 'opening_payable', 1, 'debit', 'opening_balance_equity'),
  role('finance.opening_item.recorded', 'opening_payable', 2, 'credit', 'ap_control', CONTROL),
  role(
    'finance.opening_item.recorded',
    'opening_customer_advance',
    1,
    'debit',
    'opening_balance_equity',
  ),
  role(
    'finance.opening_item.recorded',
    'opening_customer_advance',
    2,
    'credit',
    'customer_advances',
    CONTROL,
  ),
  role(
    'finance.opening_item.recorded',
    'opening_vendor_advance',
    1,
    'debit',
    'vendor_advances',
    CONTROL,
  ),
  role(
    'finance.opening_item.recorded',
    'opening_vendor_advance',
    2,
    'credit',
    'opening_balance_equity',
  ),
  link('finance.year.closed', 'income_close', 1, 'debit', 'self'),
  role('finance.year.closed', 'income_close', 2, 'credit', 'retained_earnings'),
  role('finance.year.closed', 'expense_close', 1, 'debit', 'retained_earnings'),
  link('finance.year.closed', 'expense_close', 2, 'credit', 'self'),
];

/** What `POST /v1/gl/rule-sets` with `from: 'template'` copies into the new draft (F06's path). */
export function postingRuleTemplate(): readonly PostingRuleInput[] {
  return [...DEFAULT_POSTING_RULES, ...OTHER_LANE_POSTING_RULES];
}
