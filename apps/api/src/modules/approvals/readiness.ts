import type { WorkflowReadinessItem, WorkflowSpec } from '@bos/contracts';

import { type ApproverDirectory } from './router';

/** The sentences the readiness check answers with. Exact text; the page shows them as they are. */
export const READINESS_REASONS = {
  noApprover: 'No one can approve this step today.',
  noFallback:
    'No one in its fallback roles can approve this step today, so a request that names no approver stops here.',
  notDistinct:
    'This step needs a person who did not approve an earlier step, and nobody is left today.',
  oneApprover:
    'Only one person can approve this step today, so a request they raise themselves stops here.',
} as const;

/**
 * The steps of `spec` that would stop a request today, judged with `dir` (built with no SoD list: nobody is the
 * requester yet). One entry per step id at most.
 */
export function readinessOf(spec: WorkflowSpec, dir: ApproverDirectory): WorkflowReadinessItem[] {
  throw new Error('not implemented');
}
