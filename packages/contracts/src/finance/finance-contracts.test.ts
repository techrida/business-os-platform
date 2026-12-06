import { describe, expect, it } from 'vitest';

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
  GlAccountRefDtoSchema,
  PAYROLL_RUN_DOCUMENT_TYPE,
  ReasonVersionBodySchema,
  SecondPersonBodySchema,
  VersionBodySchema,
} from '../index.js';

describe('shared Finance contracts (F00)', () => {
  it('parses the shared Finance bodies strictly', () => {
    expect(VersionBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(true);
    expect(VersionBodySchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(VersionBodySchema.safeParse({ expectedVersion: 1, extra: 1 }).success).toBe(false);

    expect(ReasonVersionBodySchema.parse({ expectedVersion: 1, reason: '  Typo  ' }).reason).toBe(
      'Typo',
    );
    expect(ReasonVersionBodySchema.safeParse({ expectedVersion: 1, reason: '   ' }).success).toBe(
      false,
    );

    expect(SecondPersonBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(true);

    expect(
      GlAccountRefDtoSchema.parse({
        id: '6f1c2a9e-1b7d-4c55-9a53-0d6f3e2b7a10',
        code: '1010',
        name: 'Cash',
      }),
    ).toEqual({ id: '6f1c2a9e-1b7d-4c55-9a53-0d6f3e2b7a10', code: '1010', name: 'Cash' });
  });

  it('names the eleven Finance document types', () => {
    expect([
      GL_CONFIG_CHANGE_DOCUMENT_TYPE,
      GL_RULE_SET_DOCUMENT_TYPE,
      GL_PERIOD_REOPEN_DOCUMENT_TYPE,
      GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
      BANK_RECONCILIATION_DOCUMENT_TYPE,
      FX_RATE_CORRECTION_DOCUMENT_TYPE,
      FX_REVALUATION_DOCUMENT_TYPE,
      ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
      ASSET_DISPOSAL_DOCUMENT_TYPE,
      EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
      PAYROLL_RUN_DOCUMENT_TYPE,
    ]).toEqual([
      'gl_config_change',
      'gl_rule_set',
      'gl_period_reopen',
      'gl_manual_journal',
      'bank_reconciliation',
      'fx_rate_correction',
      'fx_revaluation',
      'asset_depreciation_run',
      'asset_disposal',
      'employee_salary_change',
      'payroll_run',
    ]);
  });
});
