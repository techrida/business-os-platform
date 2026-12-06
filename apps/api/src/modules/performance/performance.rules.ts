// Pure rules of performance templates and cycles (P7 unit H24): template spec checks beyond the schema, cycle date
// order, the phase after each working phase, and the due date a review waits on. No I/O.
import type {
  PerformanceCycleStatus,
  PerformanceReviewStatus,
  PerformanceTemplateSpec,
} from '@bos/contracts';

/** The phase `advance` moves a cycle to; a status with no entry cannot advance. */
export const CYCLE_NEXT_PHASE: Readonly<
  Partial<Record<PerformanceCycleStatus, PerformanceCycleStatus>>
> = {
  self_review: 'manager_review',
  manager_review: 'moderation',
  moderation: 'released',
};

/** Problems of a template spec, in a fixed order; empty when it is valid. */
export function validateTemplateSpec(_spec: PerformanceTemplateSpec): string[] {
  throw new Error('not implemented');
}

/** Problems of a cycle's dates; empty when they are in order. */
export function checkCycleDates(_c: {
  periodStart: string;
  periodEnd: string;
  selfDue: string | null;
  managerDue: string | null;
  releaseOn: string | null;
}): string[] {
  throw new Error('not implemented');
}

/** The due date a review waits on at its status, for the cycle list item. */
export function reviewDueOn(
  _status: PerformanceReviewStatus,
  _cycle: { selfDue: string | null; managerDue: string | null },
): string | null {
  throw new Error('not implemented');
}
