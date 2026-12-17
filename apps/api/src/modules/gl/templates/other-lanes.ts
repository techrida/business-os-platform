// Default rules for the posting events of other lanes (P7 unit F35; names/finance/keys.md section 7c). The owning
// lane declares the event and its components (Supply: events-supply.ts; People: events-people.ts); Finance owns
// the rules. Reversal events (supply.goods_receipt.reversed, supply.bill_variance.reversed,
// supply.stock_issue.reversed) have no rules: the engine swaps the original journal.
import type { Condition, PostingDimensionKey, PostingRuleInput } from '@bos/contracts';

export type Side = PostingRuleInput['side'];

const PARTY: PostingDimensionKey[] = ['party'];
const COGS_DIMS: PostingDimensionKey[] = ['projectId'];
const ADJUST_DIMS: PostingDimensionKey[] = ['costCenterId', 'departmentId', 'projectId'];
const EXPENSE_DIMS: PostingDimensionKey[] = ['projectId', 'costCenterId'];
const EMPLOYEE: PostingDimensionKey[] = ['employeeId'];

// hasLink is tested first: evaluate() throws on a missing fact, and `all` stops at the first false.
const CATEGORY: Condition = {
  all: [
    { field: 'hasLink', op: 'eq', value: true },
    { field: 'linkOwnerType', op: 'eq', value: 'catalog_category' },
  ],
};
export const NO_LINK: Condition = { field: 'hasLink', op: 'eq', value: false };

export function role(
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

export function link(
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

/** The category's link of `purpose` when the component carries a category link, else the role (keys.md 7c last line). */
function categoryOrRole(
  eventType: string,
  componentKey: string,
  firstLineNo: number,
  side: Side,
  purpose: 'cogs' | 'stock_adjustment',
  dims: PostingDimensionKey[],
): PostingRuleInput[] {
  return [
    link(eventType, componentKey, firstLineNo, side, purpose, dims, CATEGORY),
    role(eventType, componentKey, firstLineNo + 1, side, purpose, dims, NO_LINK),
  ];
}

const RECEIPT = 'supply.goods_receipt.confirmed';
const VARIANCE = 'supply.bill_variance.posted';
const DISPATCH = 'supply.dispatch.confirmed';
const CUSTOMER_RETURN = 'supply.customer_return.received';
const VENDOR_RETURN = 'supply.vendor_return.dispatched';
const ADJUSTED = 'supply.stock.adjusted';
const ISSUE = 'supply.stock_issue.confirmed';
const CLAIM = 'people.expense_claim.approved';
const WRITE_OFF = 'people.advance.written_off';

export const OTHER_LANE_POSTING_RULES: readonly PostingRuleInput[] = [
  link(RECEIPT, 'inventory', 1, 'debit', 'inventory'),
  role(RECEIPT, 'inventory', 2, 'credit', 'grni', PARTY),

  link(VARIANCE, 'stock_up', 1, 'debit', 'inventory'),
  role(VARIANCE, 'stock_up', 2, 'credit', 'grni', PARTY),
  role(VARIANCE, 'stock_down', 1, 'debit', 'grni', PARTY),
  link(VARIANCE, 'stock_down', 2, 'credit', 'inventory'),
  role(VARIANCE, 'ppv_loss', 1, 'debit', 'purchase_price_variance'),
  role(VARIANCE, 'ppv_loss', 2, 'credit', 'grni', PARTY),
  role(VARIANCE, 'ppv_gain', 1, 'debit', 'grni', PARTY),
  role(VARIANCE, 'ppv_gain', 2, 'credit', 'purchase_price_variance'),

  ...categoryOrRole(DISPATCH, 'cogs', 1, 'debit', 'cogs', COGS_DIMS),
  link(DISPATCH, 'cogs', 3, 'credit', 'inventory'),

  link(CUSTOMER_RETURN, 'cogs_returned', 1, 'debit', 'inventory'),
  ...categoryOrRole(CUSTOMER_RETURN, 'cogs_returned', 2, 'credit', 'cogs', COGS_DIMS),

  role(VENDOR_RETURN, 'unbilled', 1, 'debit', 'grni', PARTY),
  link(VENDOR_RETURN, 'unbilled', 2, 'credit', 'inventory'),
  role(VENDOR_RETURN, 'billed', 1, 'debit', 'vendor_claims', PARTY),
  link(VENDOR_RETURN, 'billed', 2, 'credit', 'inventory'),

  link(ADJUSTED, 'gain', 1, 'debit', 'inventory'),
  ...categoryOrRole(ADJUSTED, 'gain', 2, 'credit', 'stock_adjustment', ADJUST_DIMS),
  ...categoryOrRole(ADJUSTED, 'loss', 1, 'debit', 'stock_adjustment', ADJUST_DIMS),
  link(ADJUSTED, 'loss', 3, 'credit', 'inventory'),
  link(ADJUSTED, 'landed_cost', 1, 'debit', 'inventory'),
  role(ADJUSTED, 'landed_cost', 2, 'credit', 'landed_cost_clearing'),
  link(ADJUSTED, 'opening_balance', 1, 'debit', 'inventory'),
  role(ADJUSTED, 'opening_balance', 2, 'credit', 'opening_balance_equity'),
  // Activation case 1 (plan 5e): stock billed and expensed in these books before the start date moves from the
  // expense account the bill debited to inventory. The two components carry the same amount and balance together.
  link(ADJUSTED, 'opening_from_expense', 1, 'debit', 'inventory'),
  link(ADJUSTED, 'opening_expense_credit', 1, 'credit', 'expense', EXPENSE_DIMS),
  link(ADJUSTED, 'opening_unbilled', 1, 'debit', 'inventory'),
  role(ADJUSTED, 'opening_unbilled', 2, 'credit', 'grni', PARTY),
  link(ADJUSTED, 'opening_unbilled_used', 1, 'debit', 'expense', EXPENSE_DIMS),
  role(ADJUSTED, 'opening_unbilled_used', 2, 'credit', 'grni', PARTY),

  ...categoryOrRole(ISSUE, 'issue_project', 1, 'debit', 'cogs', COGS_DIMS),
  link(ISSUE, 'issue_project', 3, 'credit', 'inventory'),
  ...categoryOrRole(ISSUE, 'issue_internal', 1, 'debit', 'stock_adjustment', ADJUST_DIMS),
  link(ISSUE, 'issue_internal', 3, 'credit', 'inventory'),
  role(ISSUE, 'issue_fixed_asset', 1, 'debit', 'asset_clearing'),
  link(ISSUE, 'issue_fixed_asset', 2, 'credit', 'inventory'),

  link(CLAIM, 'expense', 1, 'debit', 'expense', [...EXPENSE_DIMS, 'employeeId']),
  role(CLAIM, 'expense', 2, 'credit', 'employee_payable', EMPLOYEE),
  role(CLAIM, 'advance_applied', 1, 'debit', 'employee_payable', EMPLOYEE),
  role(CLAIM, 'advance_applied', 2, 'credit', 'employee_advances', EMPLOYEE),

  role(WRITE_OFF, 'advance_written_off', 1, 'debit', 'advance_write_off', EMPLOYEE),
  role(WRITE_OFF, 'advance_written_off', 2, 'credit', 'employee_advances', EMPLOYEE),
];
