// The eleven Finance workflow copies (F00, names/finance/keys.md section 5). They are written in the parsed form, so
// each owning unit's publish migration can copy them word for word and its parity test compares equal objects.
import {
  ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
  ASSET_DISPOSAL_DOCUMENT_TYPE,
  BANK_RECONCILIATION_DOCUMENT_TYPE,
  EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
  FX_RATE_CORRECTION_DOCUMENT_TYPE,
  FX_REVALUATION_DOCUMENT_TYPE,
  GL_CONFIG_CHANGE_DOCUMENT_TYPE,
  GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  GL_RULE_SET_DOCUMENT_TYPE,
  PAYROLL_RUN_DOCUMENT_TYPE,
  WorkflowSpecSchema,
  WorkflowWriteSpecSchema,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
  ASSET_DISPOSAL_WORKFLOW_SPEC,
  BANK_RECONCILIATION_WORKFLOW_SPEC,
  EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC,
  FX_RATE_CORRECTION_WORKFLOW_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC,
  GL_CONFIG_CHANGE_WORKFLOW_SPEC,
  GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
  GL_PERIOD_REOPEN_WORKFLOW_SPEC,
  GL_RULE_SET_WORKFLOW_SPEC,
  PAYROLL_RUN_WORKFLOW_SPEC,
} from './workflow-specs.js';

const FINANCE_WORKFLOWS: readonly (readonly [key: string, constant: string, spec: unknown])[] = [
  ['gl_config_change', GL_CONFIG_CHANGE_DOCUMENT_TYPE, GL_CONFIG_CHANGE_WORKFLOW_SPEC],
  ['gl_rule_set', GL_RULE_SET_DOCUMENT_TYPE, GL_RULE_SET_WORKFLOW_SPEC],
  ['gl_period_reopen', GL_PERIOD_REOPEN_DOCUMENT_TYPE, GL_PERIOD_REOPEN_WORKFLOW_SPEC],
  ['gl_manual_journal', GL_MANUAL_JOURNAL_DOCUMENT_TYPE, GL_MANUAL_JOURNAL_WORKFLOW_SPEC],
  ['bank_reconciliation', BANK_RECONCILIATION_DOCUMENT_TYPE, BANK_RECONCILIATION_WORKFLOW_SPEC],
  ['fx_rate_correction', FX_RATE_CORRECTION_DOCUMENT_TYPE, FX_RATE_CORRECTION_WORKFLOW_SPEC],
  ['fx_revaluation', FX_REVALUATION_DOCUMENT_TYPE, FX_REVALUATION_WORKFLOW_SPEC],
  [
    'asset_depreciation_run',
    ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
    ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
  ],
  ['asset_disposal', ASSET_DISPOSAL_DOCUMENT_TYPE, ASSET_DISPOSAL_WORKFLOW_SPEC],
  [
    'employee_salary_change',
    EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
    EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC,
  ],
  ['payroll_run', PAYROLL_RUN_DOCUMENT_TYPE, PAYROLL_RUN_WORKFLOW_SPEC],
];

const stepRoles = (spec: unknown) =>
  WorkflowSpecSchema.parse(spec).steps.map((step) =>
    step.kind === 'role' ? step.role : step.kind,
  );

describe('Finance workflow specs (F00)', () => {
  it.each(FINANCE_WORKFLOWS)('keeps the %s spec in its parsed form', (key, constant, spec) => {
    expect(WorkflowWriteSpecSchema.parse(spec)).toStrictEqual(spec);
    const parsed = WorkflowSpecSchema.parse(spec);
    expect(parsed.documentType).toBe(key);
    expect(parsed.documentType).toBe(constant);
  });

  it('routes manual journals, disposals, salary changes and payroll runs as the ledger says', () => {
    const journal = WorkflowSpecSchema.parse(GL_MANUAL_JOURNAL_WORKFLOW_SPEC);
    expect(stepRoles(journal)).toEqual(['finance']);
    expect(journal.rules.map((rule) => rule.id)).toEqual([
      'management',
      'founder',
      'management_second',
    ]);
    expect(journal.rules[0]?.when).toMatchObject({ value: '100000.00' });
    expect(journal.rules[1]?.when).toEqual({
      all: [
        { field: 'amountNpr', op: 'gt', value: '1000000.00' },
        { field: 'requesterIsFounder', op: 'eq', value: false },
      ],
    });
    expect(journal.rules[2]?.when).toEqual({
      all: [
        { field: 'amountNpr', op: 'gt', value: '1000000.00' },
        { field: 'requesterIsFounder', op: 'eq', value: true },
      ],
    });
    expect(stepRoles(ASSET_DISPOSAL_WORKFLOW_SPEC)).toEqual(['finance', 'management']);
    expect(stepRoles(EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC)).toEqual(['finance', 'founder']);
    expect(stepRoles(PAYROLL_RUN_WORKFLOW_SPEC)).toEqual(['finance', 'founder']);
    expect(stepRoles(GL_PERIOD_REOPEN_WORKFLOW_SPEC)).toEqual(['founder']);
    for (const spec of [
      GL_CONFIG_CHANGE_WORKFLOW_SPEC,
      GL_RULE_SET_WORKFLOW_SPEC,
      BANK_RECONCILIATION_WORKFLOW_SPEC,
      FX_RATE_CORRECTION_WORKFLOW_SPEC,
      FX_REVALUATION_WORKFLOW_SPEC,
      ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
    ]) {
      expect(stepRoles(spec)).toEqual(['finance']);
      expect(WorkflowSpecSchema.parse(spec).rules).toEqual([]);
    }
  });
});
