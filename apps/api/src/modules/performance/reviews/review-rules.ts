// Pure rules for performance review parts, answers, scores and goals (P7 unit H25).
import type {
  PerformanceCycleStatus,
  PerformancePartKind,
  PerformanceReviewStatus,
  PerformanceTemplateSpec,
  ReviewAnswers,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import { badRequest } from './reviews.errors';

export type WritablePartKind = 'self' | 'manager' | 'pm_feedback';
/** Review statuses before `moderated`. */
export const REVIEW_OPEN_STATUSES: readonly PerformanceReviewStatus[] = [
  'not_started',
  'self_submitted',
  'manager_submitted',
];
/** Review statuses from `released` on. */
export const REVIEW_RELEASED_STATUSES: readonly PerformanceReviewStatus[] = [
  'released',
  'acknowledged',
  'finalised',
];
/** Cycle phases in which self and manager parts and goals may be written. */
export const WRITING_PHASES: readonly PerformanceCycleStatus[] = ['self_review', 'manager_review'];
/** Cycle phases in which feedback may be written and invitations sent. */
export const FEEDBACK_PHASES: readonly PerformanceCycleStatus[] = [
  'self_review',
  'manager_review',
  'moderation',
];

export interface PartGate {
  kind: PerformancePartKind;
  reviewStatus: PerformanceReviewStatus;
  cycleStatus: PerformanceCycleStatus;
  /** Stored status of the target part, or null when it does not exist yet. */
  partStatus: 'draft' | 'submitted' | null;
  /** Kathmandu day, `YYYY-MM-DD`. */
  today: string;
  /** `performance_cycles.self_due`. */
  selfDue: string | null;
}

function managerTimingReady(g: PartGate): boolean {
  return (
    g.reviewStatus === 'self_submitted' ||
    (g.reviewStatus === 'not_started' && g.selfDue !== null && g.today > g.selfDue)
  );
}

export function canSavePart(g: PartGate): boolean {
  switch (g.kind) {
    case 'self':
      return (
        g.reviewStatus === 'not_started' &&
        WRITING_PHASES.includes(g.cycleStatus) &&
        (g.partStatus === null || g.partStatus === 'draft')
      );
    case 'manager':
      return (
        (g.reviewStatus === 'not_started' || g.reviewStatus === 'self_submitted') &&
        WRITING_PHASES.includes(g.cycleStatus) &&
        (g.partStatus === null || g.partStatus === 'draft')
      );
    case 'pm_feedback':
      return (
        REVIEW_OPEN_STATUSES.includes(g.reviewStatus) &&
        FEEDBACK_PHASES.includes(g.cycleStatus) &&
        g.partStatus === 'draft'
      );
    case 'addendum':
      return false;
  }
}

export function canSubmitPart(g: PartGate): boolean {
  if (!canSavePart(g)) return false;
  switch (g.kind) {
    case 'self':
      return g.partStatus === 'draft';
    case 'manager':
      return g.partStatus === 'draft' && managerTimingReady(g);
    case 'pm_feedback':
      return true;
    case 'addendum':
      return false;
  }
}

export function managerSubmitTooEarly(g: PartGate): boolean {
  return (
    g.kind === 'manager' &&
    canSavePart(g) &&
    g.partStatus === 'draft' &&
    !managerTimingReady(g)
  );
}

export function canInvite(
  reviewStatus: PerformanceReviewStatus,
  cycleStatus: PerformanceCycleStatus,
): boolean {
  return REVIEW_OPEN_STATUSES.includes(reviewStatus) && FEEDBACK_PHASES.includes(cycleStatus);
}

export function goalsEditable(
  role: 'employee' | 'manager',
  reviewStatus: PerformanceReviewStatus,
  cycleStatus: PerformanceCycleStatus,
): boolean {
  if (!WRITING_PHASES.includes(cycleStatus)) return false;
  return role === 'employee'
    ? reviewStatus === 'not_started'
    : reviewStatus === 'not_started' || reviewStatus === 'self_submitted';
}

export function questionsFor(
  spec: PerformanceTemplateSpec,
  kind: WritablePartKind,
): PerformanceTemplateSpec['sections'][number]['questions'] {
  return spec.sections
    .filter((section) => section.answeredBy.includes(kind))
    .flatMap((section) => section.questions);
}

export function checkAnswers(
  spec: PerformanceTemplateSpec,
  kind: WritablePartKind,
  answers: ReviewAnswers,
): void {
  const byId = new Map(questionsFor(spec, kind).map((q) => [q.id, q]));
  for (const [id, answer] of Object.entries(answers)) {
    const q = byId.get(id);
    if (!q) throw badRequest(`Answer for an unknown question: ${id}`);
    if (q.kind === 'rating') {
      if (answer.text !== null) {
        throw badRequest(`${q.label}: this question takes a rating, not text`);
      }
      if (
        answer.rating !== null &&
        (!Number.isInteger(answer.rating) ||
          answer.rating < spec.ratingScale.min ||
          answer.rating > spec.ratingScale.max)
      ) {
        throw badRequest(
          `${q.label}: choose a rating from ${spec.ratingScale.min} to ${spec.ratingScale.max}`,
        );
      }
    } else if (answer.rating !== null) {
      throw badRequest(`${q.label}: this question takes text, not a rating`);
    }
  }
}

export function missingRequired(
  spec: PerformanceTemplateSpec,
  kind: WritablePartKind,
  answers: ReviewAnswers,
): string[] {
  const missing: string[] = [];
  for (const q of questionsFor(spec, kind)) {
    if (!q.required) continue;
    const answer = answers[q.id];
    if (!answer) {
      missing.push(q.id);
      continue;
    }
    if (q.kind === 'rating' && answer.rating === null) {
      missing.push(q.id);
    } else if (q.kind === 'text' && (answer.text === null || answer.text.trim() === '')) {
      missing.push(q.id);
    }
  }
  return missing;
}

export function checkScore(spec: PerformanceTemplateSpec, value: number, label: string): string {
  if (!Number.isFinite(value)) {
    throw badRequest(
      `${label} must be between ${spec.ratingScale.min} and ${spec.ratingScale.max} with at most 2 decimals.`,
    );
  }
  const d = new Dec(value);
  if (d.decimalPlaces() > 2 || d.lt(spec.ratingScale.min) || d.gt(spec.ratingScale.max)) {
    throw badRequest(
      `${label} must be between ${spec.ratingScale.min} and ${spec.ratingScale.max} with at most 2 decimals.`,
    );
  }
  return d.toFixed(2);
}
