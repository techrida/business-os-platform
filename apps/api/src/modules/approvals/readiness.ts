import type { WorkflowReadinessItem, WorkflowSpec } from '@bos/contracts';

import { route, type ApproverDirectory } from './router';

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
  const sets = [
    ...(spec.steps.length === 0 ? [] : [spec.steps]),
    ...spec.rules.map((rule) => [...spec.steps, rule.add]).filter((steps) => steps.length > 0),
  ];
  const found = new Map<string, string>();

  for (const steps of sets) {
    const plan = route({ ...spec, steps, rules: [] }, {}, dir, []);
    for (const step of plan.steps) {
      const stepSpec = steps[step.seq - 1]!;
      if (found.has(stepSpec.id)) continue;

      let reason: string | undefined;
      if (step.eligibleUserIds.length === 0) {
        reason =
          stepSpec.kind === 'department_head' || stepSpec.kind === 'fact_user'
            ? READINESS_REASONS.noFallback
            : READINESS_REASONS.noApprover;
      } else if (step.blocked) {
        reason = READINESS_REASONS.notDistinct;
      } else if (step.eligibleUserIds.length === 1) {
        reason = READINESS_REASONS.oneApprover;
      }

      if (reason !== undefined) found.set(stepSpec.id, reason);
    }
  }

  return [...found].map(([stepId, reason]) => ({
    documentType: spec.documentType,
    stepId,
    reason,
  }));
}
