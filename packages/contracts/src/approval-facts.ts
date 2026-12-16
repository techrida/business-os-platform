// The facts each document type sends when it is submitted, with the label the workflow rule builder shows.
// A unit that adds an approvable document type, or a fact to one, adds its rows here in its own PR.
import { z } from 'zod';

export type ApprovalFactKind =
  'money' | 'number' | 'percent' | 'boolean' | 'text' | 'choice' | 'user';

export interface ApprovalFact {
  /** The key a workflow condition names in its `field` property (packages/contracts/src/approvals.ts:15-18). */
  key: string;
  /** Plain label the rule builder shows, for example `Total amount (NPR)`. */
  label: string;
  kind: ApprovalFactKind;
  /** For `choice`: the allowed values with their labels. */
  options?: readonly { value: string; label: string }[] | undefined;
}

export interface ApprovalFactsResponse {
  facts: Record<string, ApprovalFact[]>; // keyed by document type
}

export const ApprovalFactKindSchema = z.enum([
  'money',
  'number',
  'percent',
  'boolean',
  'text',
  'choice',
  'user',
]);

export const ApprovalFactSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(200),
  kind: ApprovalFactKindSchema,
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).optional(),
});

/** GET /v1/admin/workflows/facts. */
export const ApprovalFactsResponseSchema = z.object({
  facts: z.record(z.string(), z.array(ApprovalFactSchema)),
});

const AMOUNT_NPR: ApprovalFact = { key: 'amountNpr', label: 'Total amount (NPR)', kind: 'money' };
const RAISED_BY_FOUNDER: ApprovalFact = {
  key: 'requesterIsFounder',
  label: 'Raised by the Founder',
  kind: 'boolean',
};
const EMERGENCY: ApprovalFact = {
  key: 'isEmergency',
  label: 'Emergency purchase',
  kind: 'boolean',
};
const INVOICE_FACTS: readonly ApprovalFact[] = [
  AMOUNT_NPR,
  { key: 'fromSchedule', label: 'From an approved billing schedule', kind: 'boolean' },
  {
    key: 'kind',
    label: 'Document type',
    kind: 'choice',
    options: [
      { value: 'tax_invoice', label: 'Tax invoice' },
      { value: 'credit_note', label: 'Credit note' },
      { value: 'debit_note', label: 'Debit note' },
    ],
  },
  {
    key: 'currency',
    label: 'Currency',
    kind: 'choice',
    options: [
      { value: 'NPR', label: 'NPR' },
      { value: 'INR', label: 'INR' },
      { value: 'USD', label: 'USD' },
    ],
  },
];

/**
 * Per document type, the facts a workflow rule may test. A document type that is missing here, or maps to an empty
 * list, sends no fact a rule can test: the rule builder offers no condition for it.
 */
export const APPROVAL_FACTS: Readonly<Record<string, readonly ApprovalFact[]>> = {
  test_memo: [AMOUNT_NPR],
  memo_approver: [],
  quotation_version: [
    AMOUNT_NPR,
    { key: 'effectiveDiscountPct', label: 'Discount (%)', kind: 'percent' },
    { key: 'discountApprovalRequired', label: 'Discount above 12%', kind: 'boolean' },
    { key: 'discountAmountNpr', label: 'Discount amount (NPR)', kind: 'money' },
    { key: 'marginKnown', label: 'Margin is known', kind: 'boolean' },
    { key: 'marginPct', label: 'Margin (%)', kind: 'percent' },
    { key: 'nonStandardTerms', label: 'Non-standard terms', kind: 'boolean' },
  ],
  tax_invoice: INVOICE_FACTS,
  credit_note: INVOICE_FACTS,
  debit_note: INVOICE_FACTS,
  purchase_request: [
    { key: 'amountNpr', label: 'Estimated amount (NPR)', kind: 'money' },
    EMERGENCY,
  ],
  pr_commitment: [AMOUNT_NPR, RAISED_BY_FOUNDER, EMERGENCY],
  po_amendment: [
    { key: 'amountNpr', label: 'Amended total (NPR)', kind: 'money' },
    {
      key: 'approvedBand',
      label: 'Band the order was approved in',
      kind: 'choice',
      options: [
        { value: 'base', label: 'Base' },
        { value: 'management', label: 'Management' },
        { value: 'founder', label: 'Founder' },
      ],
    },
    RAISED_BY_FOUNDER,
  ],
  po_vendor_change: [AMOUNT_NPR, RAISED_BY_FOUNDER],
  emergency_review: [],
  vendor_bill: [
    AMOUNT_NPR,
    { key: 'poMatched', label: 'Matched to a purchase order', kind: 'boolean' },
    {
      key: 'band',
      label: 'Approval band',
      kind: 'choice',
      options: [
        { value: 'none', label: 'None' },
        { value: 'management', label: 'Management' },
        { value: 'founder', label: 'Founder' },
      ],
    },
  ],
  match_exception: [AMOUNT_NPR],
  payment_request: [
    AMOUNT_NPR,
    { key: 'allPoMatched', label: 'Every bill matched to a purchase order', kind: 'boolean' },
    RAISED_BY_FOUNDER,
  ],
  project_budget: [
    AMOUNT_NPR,
    {
      key: 'budgetKind',
      label: 'Budget kind',
      kind: 'choice',
      options: [
        { value: 'baseline', label: 'Baseline' },
        { value: 'revision', label: 'Revision' },
      ],
    },
    RAISED_BY_FOUNDER,
  ],
  change_request: [
    AMOUNT_NPR,
    {
      key: 'direction',
      label: 'Direction',
      kind: 'choice',
      options: [
        { value: 'addition', label: 'Addition' },
        { value: 'descope', label: 'Descope' },
        { value: 'none', label: 'None' },
      ],
    },
    {
      key: 'pricing',
      label: 'Pricing',
      kind: 'choice',
      options: [
        { value: 'priced', label: 'Priced' },
        { value: 'non_priced', label: 'Not priced' },
      ],
    },
    { key: 'requiresSignedAddendum', label: 'Needs a signed addendum', kind: 'boolean' },
    RAISED_BY_FOUNDER,
  ],
  uat_waiver: [
    AMOUNT_NPR,
    RAISED_BY_FOUNDER,
    { key: 'criticalCount', label: 'Open critical issues', kind: 'number' },
  ],
  project_cancellation: [RAISED_BY_FOUNDER],
  timesheet_entry: [
    { key: 'hours', label: 'Hours', kind: 'number' },
    { key: 'billable', label: 'Billable', kind: 'boolean' },
    { key: 'projectManagerUserId', label: 'Project manager', kind: 'user' },
    { key: 'lineManagerUserId', label: 'Line manager', kind: 'user' },
  ],
  contract_version: [
    { key: 'amountNpr', label: 'Contract value (NPR)', kind: 'money' },
    { key: 'amountKnown', label: 'Contract value is known', kind: 'boolean' },
    { key: 'clausesEdited', label: 'Clauses changed from the template', kind: 'boolean' },
    {
      key: 'contractType',
      label: 'Contract type',
      kind: 'choice',
      options: [
        { value: 'fixed_price', label: 'Fixed price' },
        { value: 'time_material', label: 'Time and materials' },
        { value: 'retainer_amc', label: 'Retainer / AMC' },
        { value: 'subscription', label: 'Subscription' },
        { value: 'hardware_sale', label: 'Hardware sale' },
        { value: 'nda', label: 'NDA' },
        { value: 'sla', label: 'SLA' },
        { value: 'partnership', label: 'Partnership' },
      ],
    },
    { key: 'hasApprovedQuotation', label: 'From an accepted quotation', kind: 'boolean' },
  ],
  gl_config_change: [
    {
      key: 'kind',
      label: 'Kind of change',
      kind: 'choice',
      options: [
        { value: 'account_create', label: 'Add an account' },
        { value: 'account_update', label: 'Change an account' },
        { value: 'account_retire', label: 'Retire an account' },
        { value: 'template_load', label: 'Load the default chart' },
        { value: 'roles_set', label: 'Set account roles' },
        { value: 'links_set', label: 'Set account links' },
      ],
    },
  ],
  stock_adjustment: [
    { key: 'totalValueNpr', label: 'Adjustment value (NPR)', kind: 'money' },
    { key: 'needsManagement', label: 'Needs Management', kind: 'boolean' },
    {
      key: 'reasonCode',
      label: 'Reason',
      kind: 'choice',
      options: [
        { value: 'damage', label: 'Damage' },
        { value: 'loss', label: 'Loss' },
        { value: 'found', label: 'Found' },
        { value: 'count_variance', label: 'Count variance' },
        { value: 'opening_balance', label: 'Opening balance' },
        { value: 'scrap', label: 'Scrap' },
        { value: 'correction', label: 'Correction' },
        { value: 'landed_cost', label: 'Landed cost' },
      ],
    },
    {
      key: 'source',
      label: 'Source',
      kind: 'choice',
      options: [
        { value: 'manual', label: 'Entered by hand' },
        { value: 'count', label: 'Stock count' },
        { value: 'return', label: 'Customer return' },
        { value: 'import', label: 'Opening stock import' },
        { value: 'activation', label: 'Stock valuation start' },
      ],
    },
  ],
  expense_claim: [
    { key: 'lineManagerUserId', label: 'Line manager', kind: 'user' },
    { key: 'amountNpr', label: 'Total amount (NPR)', kind: 'money' },
    {
      key: 'band',
      label: 'Approval band',
      kind: 'choice',
      options: [
        { value: 'none', label: 'Below the Management band' },
        { value: 'management', label: 'Management band' },
        { value: 'founder', label: 'Founder band' },
      ],
    },
    { key: 'overPolicy', label: 'Over a policy limit', kind: 'boolean' },
  ],
  leave_request: [
    { key: 'lineManagerUserId', label: 'Line manager', kind: 'user' },
    { key: 'days', label: 'Days of leave', kind: 'number' },
    { key: 'paid', label: 'Paid leave', kind: 'boolean' },
  ],
  asset_depreciation_run: [{ key: 'amountNpr', label: 'Depreciation total (NPR)', kind: 'money' }],
  asset_disposal: [
    { key: 'amountNpr', label: 'Asset cost (NPR)', kind: 'money' },
    {
      key: 'kind',
      label: 'Disposal type',
      kind: 'choice',
      options: [
        { value: 'sale', label: 'Sale' },
        { value: 'scrap', label: 'Scrap' },
        { value: 'loss', label: 'Loss' },
      ],
    },
  ],
  fx_rate_correction: [
    {
      key: 'currency',
      label: 'Currency',
      kind: 'choice',
      options: [
        { value: 'INR', label: 'INR' },
        { value: 'USD', label: 'USD' },
      ],
    },
  ],
  fx_revaluation: [{ key: 'amountNpr', label: 'Gains and losses together (NPR)', kind: 'money' }],
  gl_manual_journal: [
    AMOUNT_NPR,
    {
      key: 'kind',
      label: 'Kind of journal',
      kind: 'choice',
      options: [
        { value: 'adjustment', label: 'Adjustment' },
        { value: 'accrual', label: 'Accrual' },
        { value: 'reclass', label: 'Reclassification' },
        { value: 'opening', label: 'Opening balances' },
      ],
    },
    RAISED_BY_FOUNDER,
  ],
  travel_advance: [
    { key: 'amountNpr', label: 'Total amount (NPR)', kind: 'money' },
    {
      key: 'band',
      label: 'Approval band',
      kind: 'choice',
      options: [
        { value: 'none', label: 'Below the Management band' },
        { value: 'management', label: 'Management band' },
        { value: 'founder', label: 'Founder band' },
      ],
    },
    { key: 'overPolicy', label: 'Over a policy limit', kind: 'boolean' },
    { key: 'lineManagerUserId', label: 'Line manager', kind: 'user' },
  ],
  attendance_correction: [
    { key: 'lineManagerUserId', label: 'Line manager', kind: 'user' },
    { key: 'lockedPeriod', label: 'The period is locked', kind: 'boolean' },
  ],
  payroll_period_reopen: [
    {
      key: 'scope',
      label: 'What is reopened',
      kind: 'choice',
      options: [
        { value: 'period_and_register', label: 'Attendance period and register' },
        { value: 'register_only', label: 'Register only' },
      ],
    },
  ],
  payroll_run: [
    {
      key: 'action',
      label: 'Action',
      kind: 'choice',
      options: [
        { value: 'lock', label: 'Lock the run' },
        { value: 'supersede', label: 'Replace a locked run' },
      ],
    },
    {
      key: 'kind',
      label: 'Run kind',
      kind: 'choice',
      options: [
        { value: 'regular', label: 'Regular' },
        { value: 'off_cycle', label: 'Off-cycle' },
      ],
    },
  ],
};
