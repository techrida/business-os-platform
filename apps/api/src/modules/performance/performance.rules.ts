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

const hasDuplicate = (values: readonly (string | number)[]): boolean =>
  new Set(values).size !== values.length;

/** Problems of a template spec, in a fixed order; empty when it is valid. */
export function validateTemplateSpec(spec: PerformanceTemplateSpec): string[] {
  const problems: string[] = [];
  const { min, max, labels } = spec.ratingScale;
  const questions = spec.sections.flatMap((s) => s.questions);
  if (min < 0 || max > 10 || min >= max) {
    problems.push('The rating scale must run upwards between 0 and 10.');
  }
  if (labels.some((l) => l.value < min || l.value > max)) {
    problems.push('Rating labels must lie on the scale.');
  }
  if (hasDuplicate(labels.map((l) => l.value))) {
    problems.push('Each rating value can have one label.');
  }
  if (hasDuplicate(spec.sections.map((s) => s.id))) {
    problems.push('Section ids must be different.');
  }
  if (hasDuplicate(questions.map((q) => q.id))) {
    problems.push('Question ids must be different.');
  }
  if (spec.sections.some((s) => hasDuplicate(s.answeredBy))) {
    problems.push('A section lists the same answering part twice.');
  }
  if (questions.some((q) => q.kind === 'text' && q.weight !== null)) {
    problems.push('Only rating questions can have a weight.');
  }
  const weights = questions.flatMap((q) => (q.weight === null ? [] : [q.weight]));
  if (weights.length > 0 && Math.abs(weights.reduce((a, b) => a + b, 0) - 100) > 0.001) {
    problems.push('Weights must add up to 100.');
  }
  if (!spec.sections.some((s) => s.answeredBy.some((p) => p === 'self' || p === 'manager'))) {
    problems.push('At least one section must be answered by the employee or the manager.');
  }
  return problems;
}

/** Problems of a cycle's dates; empty when they are in order. */
export function checkCycleDates(c: {
  periodStart: string;
  periodEnd: string;
  selfDue: string | null;
  managerDue: string | null;
  releaseOn: string | null;
}): string[] {
  const problems: string[] = [];
  if (c.periodEnd < c.periodStart) problems.push('The period must end on or after its start.');
  const due = [c.selfDue, c.managerDue, c.releaseOn].filter((d): d is string => d !== null);
  if (due.some((d, i) => i > 0 && d < (due[i - 1] ?? d))) {
    problems.push('Due dates must be in order: self-review, manager review, release.');
  }
  return problems;
}

/** The due date a review waits on at its status, for the cycle list item. */
export function reviewDueOn(
  status: PerformanceReviewStatus,
  cycle: { selfDue: string | null; managerDue: string | null },
): string | null {
  if (status === 'not_started') return cycle.selfDue;
  if (status === 'self_submitted') return cycle.managerDue;
  return null;
}
