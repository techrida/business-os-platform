// The dev seed (tools/seed-zitadel) cannot import apps/api, so it holds word-for-word copies of the workflow specs
// the API publishes. This test is the drift alarm: if either side changes alone, it fails.
// The copies live in a small import-free module of the tool.
import {
  ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
  ASSET_DISPOSAL_DOCUMENT_TYPE,
  EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
  GL_CONFIG_CHANGE_DOCUMENT_TYPE,
  GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  GL_RULE_SET_DOCUMENT_TYPE,
  WorkflowSpecSchema,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  BANK_RECONCILIATION_WORKFLOW_SPEC as SEEDED_BANK_RECONCILIATION_SPEC,
  ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC as SEEDED_ASSET_DEPRECIATION_RUN_SPEC,
  ASSET_DISPOSAL_WORKFLOW_SPEC as SEEDED_ASSET_DISPOSAL_SPEC,
  CHANGE_REQUEST_WORKFLOW_SPEC as SEEDED_CHANGE_REQUEST_SPEC,
  EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC as SEEDED_EMPLOYEE_SALARY_CHANGE_SPEC,
  EMERGENCY_REVIEW_WORKFLOW_SPEC as SEEDED_EMERGENCY_REVIEW_SPEC,
  GL_CONFIG_CHANGE_WORKFLOW_SPEC as SEEDED_GL_CONFIG_CHANGE_SPEC,
  GL_MANUAL_JOURNAL_WORKFLOW_SPEC as SEEDED_GL_MANUAL_JOURNAL_SPEC,
  GL_PERIOD_REOPEN_WORKFLOW_SPEC as SEEDED_GL_PERIOD_REOPEN_SPEC,
  GL_RULE_SET_WORKFLOW_SPEC as SEEDED_GL_RULE_SET_SPEC,
  MATCH_EXCEPTION_WORKFLOW_SPEC as SEEDED_MATCH_EXCEPTION_SPEC,
  PAYMENT_REQUEST_WORKFLOW_SPEC as SEEDED_PAYMENT_REQUEST_SPEC,
  PO_AMENDMENT_WORKFLOW_SPEC as SEEDED_PO_AMENDMENT_SPEC,
  PO_VENDOR_CHANGE_WORKFLOW_SPEC as SEEDED_PO_VENDOR_CHANGE_SPEC,
  PR_COMMITMENT_WORKFLOW_SPEC as SEEDED_PR_COMMITMENT_SPEC,
  PROJECT_BUDGET_WORKFLOW_SPEC as SEEDED_PROJECT_BUDGET_SPEC,
  PROJECT_CANCELLATION_WORKFLOW_SPEC as SEEDED_PROJECT_CANCELLATION_SPEC,
  PURCHASE_REQUEST_WORKFLOW_SPEC as SEEDED_PURCHASE_REQUEST_SPEC,
  STOCK_ADJUSTMENT_WORKFLOW_SPEC as SEEDED_STOCK_ADJUSTMENT_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC as SEEDED_TIMESHEET_ENTRY_SPEC,
  UAT_WAIVER_WORKFLOW_SPEC as SEEDED_UAT_WAIVER_SPEC,
  VENDOR_BILL_WORKFLOW_SPEC as SEEDED_VENDOR_BILL_SPEC,
  FX_RATE_CORRECTION_WORKFLOW_SPEC as SEEDED_FX_RATE_CORRECTION_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC as SEEDED_FX_REVALUATION_SPEC,
} from '../../../../../tools/seed-zitadel/src/workflow-specs';
import {
  ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
  ASSET_DISPOSAL_WORKFLOW_SPEC,
} from '../assets/depreciation/asset-depreciation-rules';
import { BANK_RECONCILIATION_WORKFLOW_SPEC } from '../bank/reconciliations/bank-reconciliation.rules';
import { P5_WORKFLOW_SEEDS } from '../access-settings/access-catalogue';
import { GL_CONFIG_CHANGE_WORKFLOW_SPEC } from '../gl/accounts/gl-accounts.rules';
import { EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC } from '../payroll/salaries/employee-salaries.rules';
import { GL_MANUAL_JOURNAL_WORKFLOW_SPEC } from '../gl/manual-journals/gl-manual-journals.rules.js';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from '../gl/periods/gl-periods.rules';
import { GL_RULE_SET_WORKFLOW_SPEC } from '../gl/rules/gl-rules.rules';
import { FX_RATE_CORRECTION_WORKFLOW_SPEC, FX_REVALUATION_WORKFLOW_SPEC } from '../fx/fx-rules';
import {
  MATCH_EXCEPTION_DOCUMENT_TYPE,
  MATCH_EXCEPTION_WORKFLOW_SPEC,
  VENDOR_BILL_DOCUMENT_TYPE,
  VENDOR_BILL_WORKFLOW_SPEC,
} from '../payables/bills/vendor-bill.rules';
import {
  PAYMENT_REQUEST_DOCUMENT_TYPE,
  PAYMENT_REQUEST_WORKFLOW_SPEC,
} from '../payables/payment-requests/payment-request.rules';
import { STOCK_ADJUSTMENT_DOCUMENT_TYPE } from '@bos/contracts';
import { STOCK_ADJUSTMENT_WORKFLOW_SPEC } from '../inventory/adjustments/stock-adjustment.rules';
import {
  EMERGENCY_REVIEW_DOCUMENT_TYPE,
  EMERGENCY_REVIEW_WORKFLOW_SPEC,
} from './receipts/emergency-review';
import {
  PO_VENDOR_CHANGE_DOCUMENT_TYPE,
  PO_VENDOR_CHANGE_WORKFLOW_SPEC,
} from './orders/po-vendor-change.rules';
import {
  PO_AMENDMENT_DOCUMENT_TYPE,
  PO_AMENDMENT_WORKFLOW_SPEC,
} from './orders/purchase-order.rules';
import {
  PURCHASE_REQUEST_DOCUMENT_TYPE,
  PURCHASE_REQUEST_WORKFLOW_SPEC,
} from './requests/purchase-request.rules';
import {
  PR_COMMITMENT_DOCUMENT_TYPE,
  PR_COMMITMENT_WORKFLOW_SPEC,
} from './sourcing/sourcing.rules';

describe('seed workflow parity', () => {
  it('seeds the asset_depreciation_run workflow with exactly the spec the API publishes', () => {
    expect(SEEDED_ASSET_DEPRECIATION_RUN_SPEC).toStrictEqual(ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_ASSET_DEPRECIATION_RUN_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_ASSET_DEPRECIATION_RUN_SPEC).documentType).toBe(
      ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
    );
  });

  it('seeds the asset_disposal workflow with exactly the spec the API publishes', () => {
    expect(SEEDED_ASSET_DISPOSAL_SPEC).toStrictEqual(ASSET_DISPOSAL_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_ASSET_DISPOSAL_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(ASSET_DISPOSAL_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_ASSET_DISPOSAL_SPEC).documentType).toBe(
      ASSET_DISPOSAL_DOCUMENT_TYPE,
    );
  });

  it('seeds fx_rate_correction with exactly the spec the API publishes', () => {
    expect(SEEDED_FX_RATE_CORRECTION_SPEC).toStrictEqual(FX_RATE_CORRECTION_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_FX_RATE_CORRECTION_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(FX_RATE_CORRECTION_WORKFLOW_SPEC),
    );
  });

  it('seeds fx_revaluation with exactly the spec the API publishes', () => {
    expect(SEEDED_FX_REVALUATION_SPEC).toStrictEqual(FX_REVALUATION_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_FX_REVALUATION_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(FX_REVALUATION_WORKFLOW_SPEC),
    );
  });

  it('seeds purchase_request with exactly the spec the API publishes', () => {
    expect(SEEDED_PURCHASE_REQUEST_SPEC).toStrictEqual(PURCHASE_REQUEST_WORKFLOW_SPEC);
    // What the seed stores is the schema's defaulted form, so that form must match too.
    expect(WorkflowSpecSchema.parse(SEEDED_PURCHASE_REQUEST_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(PURCHASE_REQUEST_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_PURCHASE_REQUEST_SPEC).documentType).toBe(
      PURCHASE_REQUEST_DOCUMENT_TYPE,
    );
  });

  it('seeds pr_commitment with exactly the spec the API publishes', () => {
    expect(SEEDED_PR_COMMITMENT_SPEC).toStrictEqual(PR_COMMITMENT_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_PR_COMMITMENT_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(PR_COMMITMENT_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_PR_COMMITMENT_SPEC).documentType).toBe(
      PR_COMMITMENT_DOCUMENT_TYPE,
    );
  });

  it('seeds po_amendment with exactly the spec the API publishes', () => {
    expect(SEEDED_PO_AMENDMENT_SPEC).toStrictEqual(PO_AMENDMENT_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_PO_AMENDMENT_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(PO_AMENDMENT_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_PO_AMENDMENT_SPEC).documentType).toBe(
      PO_AMENDMENT_DOCUMENT_TYPE,
    );
  });

  it('seeds po_vendor_change with exactly the spec the API publishes', () => {
    expect(SEEDED_PO_VENDOR_CHANGE_SPEC).toStrictEqual(PO_VENDOR_CHANGE_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_PO_VENDOR_CHANGE_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(PO_VENDOR_CHANGE_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_PO_VENDOR_CHANGE_SPEC).documentType).toBe(
      PO_VENDOR_CHANGE_DOCUMENT_TYPE,
    );
  });

  it('seeds emergency_review with exactly the spec the API publishes', () => {
    expect(SEEDED_EMERGENCY_REVIEW_SPEC).toStrictEqual(EMERGENCY_REVIEW_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_EMERGENCY_REVIEW_SPEC).documentType).toBe(
      EMERGENCY_REVIEW_DOCUMENT_TYPE,
    );
  });

  it('seeds stock_adjustment with exactly the spec the API publishes', () => {
    expect(SEEDED_STOCK_ADJUSTMENT_SPEC).toStrictEqual(STOCK_ADJUSTMENT_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_STOCK_ADJUSTMENT_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(STOCK_ADJUSTMENT_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_STOCK_ADJUSTMENT_SPEC).documentType).toBe(
      STOCK_ADJUSTMENT_DOCUMENT_TYPE,
    );
  });

  it('seeds vendor_bill with exactly the spec the API publishes', () => {
    expect(SEEDED_VENDOR_BILL_SPEC).toStrictEqual(VENDOR_BILL_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_VENDOR_BILL_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(VENDOR_BILL_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_VENDOR_BILL_SPEC).documentType).toBe(
      VENDOR_BILL_DOCUMENT_TYPE,
    );
  });

  it('seeds match_exception with exactly the spec the API publishes', () => {
    expect(SEEDED_MATCH_EXCEPTION_SPEC).toStrictEqual(MATCH_EXCEPTION_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_MATCH_EXCEPTION_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(MATCH_EXCEPTION_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_MATCH_EXCEPTION_SPEC).documentType).toBe(
      MATCH_EXCEPTION_DOCUMENT_TYPE,
    );
  });

  it('seeds payment_request with exactly the spec the API publishes', () => {
    expect(SEEDED_PAYMENT_REQUEST_SPEC).toStrictEqual(PAYMENT_REQUEST_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_PAYMENT_REQUEST_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(PAYMENT_REQUEST_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_PAYMENT_REQUEST_SPEC).documentType).toBe(
      PAYMENT_REQUEST_DOCUMENT_TYPE,
    );
  });

  it('seeds gl_rule_set with exactly the spec the API publishes', () => {
    expect(SEEDED_GL_RULE_SET_SPEC).toStrictEqual(GL_RULE_SET_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_GL_RULE_SET_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(GL_RULE_SET_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_GL_RULE_SET_SPEC).documentType).toBe(
      GL_RULE_SET_DOCUMENT_TYPE,
    );
  });

  it('seeds gl_config_change with exactly the spec the API publishes', () => {
    expect(SEEDED_GL_CONFIG_CHANGE_SPEC).toStrictEqual(GL_CONFIG_CHANGE_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_GL_CONFIG_CHANGE_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(GL_CONFIG_CHANGE_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_GL_CONFIG_CHANGE_SPEC).documentType).toBe(
      GL_CONFIG_CHANGE_DOCUMENT_TYPE,
    );
  });

  it('seeds gl_manual_journal with exactly the spec the API publishes', () => {
    expect(SEEDED_GL_MANUAL_JOURNAL_SPEC).toStrictEqual(GL_MANUAL_JOURNAL_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_GL_MANUAL_JOURNAL_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(GL_MANUAL_JOURNAL_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_GL_MANUAL_JOURNAL_SPEC).documentType).toBe(
      GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
    );
  });

  it('seeds gl_period_reopen with exactly the spec the API publishes', () => {
    expect(SEEDED_GL_PERIOD_REOPEN_SPEC).toStrictEqual(GL_PERIOD_REOPEN_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_GL_PERIOD_REOPEN_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(GL_PERIOD_REOPEN_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(GL_PERIOD_REOPEN_WORKFLOW_SPEC).documentType).toBe(
      GL_PERIOD_REOPEN_DOCUMENT_TYPE,
    );
  });

  // P5: the seed's copies are the API's P5_WORKFLOW_SEEDS, in order (migrations 0224, 0226 and 0227 copy the seed's; the
  // seed's p5-migration-parity test pins that side).
  it('seeds the P5 workflows with exactly the specs, keys and names the API publishes', () => {
    expect(P5_WORKFLOW_SEEDS.map(({ key, name, spec }) => ({ key, name, spec }))).toStrictEqual([
      { key: 'project_budget', name: 'Project budget', spec: SEEDED_PROJECT_BUDGET_SPEC },
      { key: 'change_request', name: 'Change request', spec: SEEDED_CHANGE_REQUEST_SPEC },
      { key: 'uat_waiver', name: 'Acceptance testing waiver', spec: SEEDED_UAT_WAIVER_SPEC },
      {
        key: 'project_cancellation',
        name: 'Project cancellation',
        spec: SEEDED_PROJECT_CANCELLATION_SPEC,
      },
      { key: 'timesheet_entry', name: 'Timesheet entry', spec: SEEDED_TIMESHEET_ENTRY_SPEC },
    ]);
    for (const { key, spec } of P5_WORKFLOW_SEEDS) {
      expect(WorkflowSpecSchema.parse(spec).documentType).toBe(key);
      // What the seed stores is the parsed form, so the engine must not add a default the literal lacks.
      expect(WorkflowSpecSchema.parse(spec)).toStrictEqual(spec);
    }
  });

  it('seeds bank_reconciliation with exactly the spec the API publishes', () => {
    expect(SEEDED_BANK_RECONCILIATION_SPEC).toStrictEqual(BANK_RECONCILIATION_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_BANK_RECONCILIATION_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(BANK_RECONCILIATION_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(BANK_RECONCILIATION_WORKFLOW_SPEC).documentType).toBe(
      'bank_reconciliation',
    );
  });

  it('seeds employee_salary_change with exactly the spec the API publishes', () => {
    expect(SEEDED_EMPLOYEE_SALARY_CHANGE_SPEC).toStrictEqual(EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC);
    expect(WorkflowSpecSchema.parse(SEEDED_EMPLOYEE_SALARY_CHANGE_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC),
    );
    expect(WorkflowSpecSchema.parse(SEEDED_EMPLOYEE_SALARY_CHANGE_SPEC).documentType).toBe(
      EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
    );
  });
});
