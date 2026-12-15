/** Copy of FX_RATE_CORRECTION_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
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

/** Copy of FX_REVALUATION_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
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

export const FX_RATE_CORRECTION_DOCUMENT_TYPE = 'fx_rate_correction';
export const FX_REVALUATION_DOCUMENT_TYPE = 'fx_revaluation';
