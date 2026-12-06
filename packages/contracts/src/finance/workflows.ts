// Finance approval document types (names/finance/keys.md section 5). Each is also its workflow key; the seed
// (tools/seed-zitadel/src/workflow-specs.ts) and each unit's publish migration use the same string.
export const GL_CONFIG_CHANGE_DOCUMENT_TYPE = 'gl_config_change';
export const GL_RULE_SET_DOCUMENT_TYPE = 'gl_rule_set';
export const GL_PERIOD_REOPEN_DOCUMENT_TYPE = 'gl_period_reopen';
export const GL_MANUAL_JOURNAL_DOCUMENT_TYPE = 'gl_manual_journal';
export const BANK_RECONCILIATION_DOCUMENT_TYPE = 'bank_reconciliation';
export const FX_RATE_CORRECTION_DOCUMENT_TYPE = 'fx_rate_correction';
export const FX_REVALUATION_DOCUMENT_TYPE = 'fx_revaluation';
export const ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE = 'asset_depreciation_run';
export const ASSET_DISPOSAL_DOCUMENT_TYPE = 'asset_disposal';
export const EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE = 'employee_salary_change';
export const PAYROLL_RUN_DOCUMENT_TYPE = 'payroll_run';
