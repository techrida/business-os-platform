// Word-for-word copies of the P4 approval workflow specs that the API owns. This tool does not depend on
// apps/api, so it cannot import them; `apps/api/src/modules/procurement/workflow-seed-parity.test.ts` imports
// both sides and fails when they drift. This file has no imports on purpose, so that test can load it.
// Change a spec in the API first, then copy it here; never edit one side alone.

/**
 * Copy of PURCHASE_REQUEST_WORKFLOW_SPEC (apps/api/src/modules/procurement/requests/purchase-request.rules.ts).
 * `documentType` is the literal of PURCHASE_REQUEST_DOCUMENT_TYPE.
 */
export const PURCHASE_REQUEST_WORKFLOW_SPEC: unknown = {
  documentType: 'purchase_request',
  steps: [
    {
      id: 'department_head',
      kind: 'department_head',
      fallbackRole: 'operations_head',
      reason: 'Base route: the head of the requesting department approves the need',
    },
  ],
  rules: [
    {
      id: 'emergency',
      when: { field: 'isEmergency', op: 'eq', value: true },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because this is an emergency purchase request',
      },
      position: 'end',
      reason: 'Emergency purchase request',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * Copy of PR_COMMITMENT_WORKFLOW_SPEC (apps/api/src/modules/procurement/sourcing/sourcing.rules.ts).
 * `documentType` is the literal of PR_COMMITMENT_DOCUMENT_TYPE.
 */
export const PR_COMMITMENT_WORKFLOW_SPEC: unknown = {
  documentType: 'pr_commitment',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: an Accountant checks the recommended quotation',
    },
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance commits the budget',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the commitment exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Commitment of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the commitment exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Commitment of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: 'A second Management approval replaces the Founder, who raised this request (AD8)',
      },
      position: 'end',
      reason: 'The Founder raised a commitment of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/**
 * Copy of PO_AMENDMENT_WORKFLOW_SPEC (apps/api/src/modules/procurement/orders/purchase-order.rules.ts).
 * `documentType` is the literal of PO_AMENDMENT_DOCUMENT_TYPE.
 */
export const PO_AMENDMENT_WORKFLOW_SPEC: unknown = {
  documentType: 'po_amendment',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: an Accountant checks the amended purchase order',
    },
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance commits the amended budget',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the amended order exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Amended order of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the amended order exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Amended order of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: 'A second Management approval replaces the Founder, who amended this order (AD8)',
      },
      position: 'end',
      reason: 'The Founder amended an order to NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/**
 * Copy of PO_VENDOR_CHANGE_WORKFLOW_SPEC (apps/api/src/modules/procurement/orders/po-vendor-change.rules.ts).
 * `documentType` is the literal of PO_VENDOR_CHANGE_DOCUMENT_TYPE.
 */
export const PO_VENDOR_CHANGE_WORKFLOW_SPEC: unknown = {
  documentType: 'po_vendor_change',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: "Base route: an Accountant checks the new vendor's quotation",
    },
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: "Base route: Finance commits the budget for the changed vendor's order",
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: "Management approval because the changed vendor's order exceeds NPR 100,000.00",
      },
      position: 'end',
      reason: "Changed vendor's order of NPR {amountNpr} is above NPR 100,000.00",
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: "Founder approval because the changed vendor's order exceeds NPR 1,000,000.00",
      },
      position: 'end',
      reason: "Changed vendor's order of NPR {amountNpr} is above NPR 1,000,000.00",
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: 'A second Management approval replaces the Founder, who swapped the vendor (AD8)',
      },
      position: 'end',
      reason: "The Founder swapped this order's vendor to NPR {amountNpr}, above NPR 1,000,000.00",
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/**
 * Copy of VENDOR_BILL_WORKFLOW_SPEC (apps/api/src/modules/payables/bills/vendor-bill.rules.ts).
 * `documentType` is the literal of VENDOR_BILL_DOCUMENT_TYPE.
 */
export const VENDOR_BILL_WORKFLOW_SPEC: unknown = {
  documentType: 'vendor_bill',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: an Accountant who did not enter the bill checks it',
    },
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance accepts the payable',
    },
  ],
  rules: [
    {
      id: 'management',
      when: {
        all: [
          { field: 'poMatched', op: 'eq', value: false },
          { field: 'band', op: 'in', value: ['management', 'founder'] },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval because a bill without a purchase order exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Non-PO bill of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'poMatched', op: 'eq', value: false },
          { field: 'band', op: 'eq', value: 'founder' },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because a bill without a purchase order exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Non-PO bill of NPR {amountNpr} is above NPR 1,000,000.00',
    },
  ],
};

/**
 * Copy of MATCH_EXCEPTION_WORKFLOW_SPEC (apps/api/src/modules/payables/bills/vendor-bill.rules.ts).
 * `documentType` is the literal of MATCH_EXCEPTION_DOCUMENT_TYPE.
 */
export const MATCH_EXCEPTION_WORKFLOW_SPEC: unknown = {
  documentType: 'match_exception',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance decides whether a bill outside the match tolerance may go to approval',
    },
  ],
  rules: [],
};

/**
 * Copy of PAYMENT_REQUEST_WORKFLOW_SPEC (apps/api/src/modules/payables/payment-requests/payment-request.rules.ts).
 * `documentType` is the literal of PAYMENT_REQUEST_DOCUMENT_TYPE.
 */
export const PAYMENT_REQUEST_WORKFLOW_SPEC: unknown = {
  documentType: 'payment_request',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance approves the payment',
    },
  ],
  rules: [
    {
      id: 'management',
      when: {
        all: [
          { field: 'allPoMatched', op: 'eq', value: false },
          { field: 'amountNpr', op: 'gt', value: '100000.00' },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because a payment not fully PO-matched exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Payment of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'allPoMatched', op: 'eq', value: false },
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because a payment not fully PO-matched exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Payment of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'allPoMatched', op: 'eq', value: false },
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: 'A second Management approval replaces the Founder, who raised this payment (AD8)',
      },
      position: 'end',
      reason: 'The Founder raised a payment of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
};

/**
 * Copy of EMERGENCY_REVIEW_WORKFLOW_SPEC (apps/api/src/modules/procurement/receipts/emergency-review.ts).
 */
export const EMERGENCY_REVIEW_WORKFLOW_SPEC: unknown = {
  documentType: 'emergency_review',
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Management reviews an emergency purchase after it was received',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 72, escalateAfterHours: 168, escalateTo: { role: 'founder' } },
};

/** Copy of STOCK_ADJUSTMENT_WORKFLOW_SPEC (apps/api/src/modules/inventory/adjustments/stock-adjustment.rules.ts). */
export const STOCK_ADJUSTMENT_WORKFLOW_SPEC: unknown = {
  documentType: 'stock_adjustment',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance approves every stock adjustment',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { all: [{ field: 'needsManagement', op: 'eq', value: true }] },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval because no limit is set in Settings or the adjustment is above it',
      },
      position: 'end',
      reason: 'Stock adjustment of NPR {totalValueNpr} needs Management',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

// --- P5 (migration 0224 seeds the first three for entities that existed before it, 0227 the timesheet one) ---
// Copies of P5_WORKFLOW_SEEDS (apps/api/src/modules/access-settings/access-catalogue.ts), with the AD8 split written
// out: above NPR 1,000,000 the Founder approves, unless the Founder raised the request; then a second Management
// approver does. `apps/api/src/modules/procurement/workflow-seed-parity.test.ts` pins them to the API's, and
// `p5-migration-parity.test.ts` pins migration 0224's and 0227's copies to these.

/** Copy of PROJECT_BUDGET_WORKFLOW_SPEC (D-P5-09). */
export const PROJECT_BUDGET_WORKFLOW_SPEC: unknown = {
  documentType: 'project_budget',
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management approves every project budget and budget revision',
    },
  ],
  rules: [
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the project budget exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Project budget of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: 'A second Management approval replaces the Founder, who raised this budget (AD8)',
      },
      position: 'end',
      reason: 'The Founder raised this budget, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of CHANGE_REQUEST_WORKFLOW_SPEC (US-214, D-P5-08; the band is on the NPR magnitude). */
export const CHANGE_REQUEST_WORKFLOW_SPEC: unknown = {
  documentType: 'change_request',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance checks the commercial impact of the change request',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the change request exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Change request of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the change request exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Change request of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason:
          'A second Management approval replaces the Founder, who raised this change request (AD8)',
      },
      position: 'end',
      reason: 'The Founder raised this change request, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of UAT_WAIVER_WORKFLOW_SPEC (D-P5-12). */
export const UAT_WAIVER_WORKFLOW_SPEC: unknown = {
  documentType: 'uat_waiver',
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management decides whether open critical findings may be waived',
    },
  ],
  rules: [
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the project value exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Project value of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason:
          'A second Management approval replaces the Founder, who asked for this waiver (AD8)',
      },
      position: 'end',
      reason: 'The Founder asked for this waiver, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of PROJECT_CANCELLATION_WORKFLOW_SPEC (P5-U3; migration 0226 seeds it). */
export const PROJECT_CANCELLATION_WORKFLOW_SPEC: unknown = {
  documentType: 'project_cancellation',
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management approves every project cancellation',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of TIMESHEET_ENTRY_WORKFLOW_SPEC (D-P5-11); migration 0227 seeds it for entities that existed before. */
export const TIMESHEET_ENTRY_WORKFLOW_SPEC: unknown = {
  documentType: 'timesheet_entry',
  steps: [
    {
      id: 'line_manager',
      kind: 'department_head',
      fallbackRoles: ['operations_head', 'management'],
      reason: "Line manager approval: the head of the employee's department",
    },
    {
      id: 'project_manager',
      kind: 'fact_user',
      fact: 'projectManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Project Manager approval of time logged on the project',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'operations_head' } },
};

/** Copy of LEAVE_REQUEST_WORKFLOW_SPEC (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const LEAVE_REQUEST_WORKFLOW_SPEC: unknown = {
  documentType: 'leave_request',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval',
    },
    { id: 'hr', kind: 'role', role: 'hr', reason: 'HR checks the balance and the leave rules' },
  ],
  rules: [],
  distinctApprovers: false,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of ATTENDANCE_CORRECTION_WORKFLOW_SPEC (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const ATTENDANCE_CORRECTION_WORKFLOW_SPEC: unknown = {
  documentType: 'attendance_correction',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval',
    },
    { id: 'hr', kind: 'role', role: 'hr', reason: 'HR applies the correction' },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'lockedPeriod', op: 'eq', value: true },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the attendance period is locked',
      },
      position: 'end',
      reason: 'The correction is for a locked attendance period',
    },
  ],
  distinctApprovers: false,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of EXPENSE_CLAIM_WORKFLOW_SPEC (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const EXPENSE_CLAIM_WORKFLOW_SPEC: unknown = {
  documentType: 'expense_claim',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval',
    },
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'The Accountant checks the receipts',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance accepts the payable' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'band', op: 'in', value: ['management', 'founder'] },
          { field: 'overPolicy', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval because the amount is above the Management band or over a policy limit',
      },
      position: 'end',
      reason: 'NPR {amountNpr} is above the Management band, or a line is over a policy limit',
    },
    {
      id: 'founder',
      when: { field: 'band', op: 'eq', value: 'founder' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the amount is above the Founder band',
      },
      position: 'end',
      reason: 'NPR {amountNpr} is above the Founder band',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of TRAVEL_ADVANCE_WORKFLOW_SPEC (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const TRAVEL_ADVANCE_WORKFLOW_SPEC: unknown = {
  documentType: 'travel_advance',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval',
    },
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'The Accountant checks the request',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance accepts the advance' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'band', op: 'in', value: ['management', 'founder'] },
          { field: 'overPolicy', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval because the amount is above the Management band or over a policy limit',
      },
      position: 'end',
      reason: 'NPR {amountNpr} is above the Management band, or a line is over a policy limit',
    },
    {
      id: 'founder',
      when: { field: 'band', op: 'eq', value: 'founder' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the amount is above the Founder band',
      },
      position: 'end',
      reason: 'NPR {amountNpr} is above the Founder band',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC: unknown = {
  documentType: 'payroll_period_reopen',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance confirms the payroll run has not used the register',
    },
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Management approves reopening a locked period',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/** Copy of TIMESHEET_ENTRY_WORKFLOW_SPEC_V2 (P7 People, H01); the unit named in access-catalogue.ts publishes it. */
export const TIMESHEET_ENTRY_WORKFLOW_SPEC_V2: unknown = {
  documentType: 'timesheet_entry',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval: the reporting line of the employee',
    },
    {
      id: 'project_manager',
      kind: 'fact_user',
      fact: 'projectManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Project Manager approval of time logged on the project',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'operations_head' } },
};

/** Copy of the gl_config_change workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const GL_CONFIG_CHANGE_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_config_change',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves every change to the chart of accounts, its account roles and links',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the gl_rule_set workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const GL_RULE_SET_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_rule_set',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a new set of posting rules before it becomes active',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the gl_period_reopen workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const GL_PERIOD_REOPEN_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_period_reopen',
  steps: [
    {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'The Founder approves reopening a closed accounting period',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the gl_manual_journal workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const GL_MANUAL_JOURNAL_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_manual_journal',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance approves every manual journal',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the manual journal exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Manual journal of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the manual journal exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Manual journal of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason:
          'A second Management approval replaces the Founder, who prepared this manual journal (AD8)',
      },
      position: 'end',
      reason:
        'The Founder prepared this manual journal, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the bank_reconciliation workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const BANK_RECONCILIATION_WORKFLOW_SPEC: unknown = {
  documentType: 'bank_reconciliation',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a bank reconciliation another person prepared',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the fx_rate_correction workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const FX_RATE_CORRECTION_WORKFLOW_SPEC: unknown = {
  documentType: 'fx_rate_correction',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a correction of a saved exchange rate',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the fx_revaluation workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const FX_REVALUATION_WORKFLOW_SPEC: unknown = {
  documentType: 'fx_revaluation',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a currency revaluation before it is posted',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the asset_depreciation_run workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC: unknown = {
  documentType: 'asset_depreciation_run',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a depreciation run before it is posted',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the asset_disposal workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const ASSET_DISPOSAL_WORKFLOW_SPEC: unknown = {
  documentType: 'asset_disposal',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance checks the disposal of a fixed asset',
    },
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Management approves the disposal of a fixed asset',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the employee_salary_change workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC: unknown = {
  documentType: 'employee_salary_change',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance checks a salary change',
    },
    {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'The Founder approves a salary change',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** Copy of the payroll_run workflow (F00, finance/keys.md section 5). Its publish migration copies it word for word. */
export const PAYROLL_RUN_WORKFLOW_SPEC: unknown = {
  documentType: 'payroll_run',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance checks the payroll run',
    },
    {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'The Founder approves the payroll run',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * v1 of the contract approval route (P7 unit C15). Owned by this tool, not copied from the API: migration 0960 seeds
 * the same spec for entities that existed before it, and db-seed.test.ts keeps the two equal. `amountKnown` guards
 * `amountNpr`, which is null for NDA, SLA and partnership contracts.
 */
export const CONTRACT_VERSION_WORKFLOW_SPEC: unknown = {
  documentType: 'contract_version',
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management approves the contract',
    },
  ],
  rules: [
    {
      id: 'over-10-lakh',
      when: {
        all: [
          { field: 'amountKnown', op: 'eq', value: true },
          { field: 'amountNpr', op: 'gt', value: '1000000' },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the contract value exceeds NPR 10,00,000',
      },
      position: 'end',
      reason: 'Contract value over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
