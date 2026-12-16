/** Copy of ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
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

/** Copy of ASSET_DISPOSAL_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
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
