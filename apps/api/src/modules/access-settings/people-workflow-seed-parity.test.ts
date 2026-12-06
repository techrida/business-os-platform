// The dev seed (tools/seed-zitadel) cannot import apps/api, so it holds word-for-word copies of the six People workflow
// specs (P7, H01) that the later People units publish. This test is the drift alarm: if either side changes alone, it
// fails. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/access-settings/people-workflow-seed-parity.test.ts
import { WorkflowSpecSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ATTENDANCE_CORRECTION_WORKFLOW_SPEC as SEEDED_ATTENDANCE_CORRECTION_SPEC,
  EXPENSE_CLAIM_WORKFLOW_SPEC as SEEDED_EXPENSE_CLAIM_SPEC,
  LEAVE_REQUEST_WORKFLOW_SPEC as SEEDED_LEAVE_REQUEST_SPEC,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC as SEEDED_PAYROLL_PERIOD_REOPEN_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2 as SEEDED_TIMESHEET_ENTRY_SPEC_V2,
  TRAVEL_ADVANCE_WORKFLOW_SPEC as SEEDED_TRAVEL_ADVANCE_SPEC,
} from '../../../../../tools/seed-zitadel/src/workflow-specs';
import {
  ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  EXPENSE_CLAIM_WORKFLOW_SPEC,
  LEAVE_REQUEST_WORKFLOW_SPEC,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
  TRAVEL_ADVANCE_WORKFLOW_SPEC,
} from './access-catalogue';

const PAIRS: [name: string, seeded: unknown, api: unknown][] = [
  ['leave_request', SEEDED_LEAVE_REQUEST_SPEC, LEAVE_REQUEST_WORKFLOW_SPEC],
  ['attendance_correction', SEEDED_ATTENDANCE_CORRECTION_SPEC, ATTENDANCE_CORRECTION_WORKFLOW_SPEC],
  ['expense_claim', SEEDED_EXPENSE_CLAIM_SPEC, EXPENSE_CLAIM_WORKFLOW_SPEC],
  ['travel_advance', SEEDED_TRAVEL_ADVANCE_SPEC, TRAVEL_ADVANCE_WORKFLOW_SPEC],
  ['payroll_period_reopen', SEEDED_PAYROLL_PERIOD_REOPEN_SPEC, PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC],
  ['timesheet_entry v2', SEEDED_TIMESHEET_ENTRY_SPEC_V2, TIMESHEET_ENTRY_WORKFLOW_SPEC_V2],
];

describe('People workflow seed copies (P7, H01)', () => {
  it('seeds the People workflows with exactly the specs the API publishes', () => {
    for (const [name, seeded, api] of PAIRS) {
      expect([name, seeded]).toStrictEqual([name, api]);
    }
  });

  it('the parsed form of each spec equals the literal', () => {
    // What the seed stores is the parsed form, so the engine must not add a default the literal lacks.
    for (const [name, , spec] of PAIRS) {
      expect([name, WorkflowSpecSchema.parse(spec)]).toStrictEqual([name, spec]);
    }
  });
});
