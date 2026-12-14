// Pure rules for performance review parts, answers, scores and goals (P7 unit H25).
import type {
  PerformanceCycleStatus,
  PerformancePartKind,
  PerformanceReviewStatus,
  PerformanceTemplateSpec,
  ReviewAnswers,
} from '@bos/contracts';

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

export function canSavePart(_g: PartGate): boolean {
  throw new Error('not implemented');
}

export function canSubmitPart(_g: PartGate): boolean {
  throw new Error('not implemented');
}

export function managerSubmitTooEarly(_g: PartGate): boolean {
  throw new Error('not implemented');
}

export function canInvite(
  _reviewStatus: PerformanceReviewStatus,
  _cycleStatus: PerformanceCycleStatus,
): boolean {
  throw new Error('not implemented');
}

export function goalsEditable(
  _role: 'employee' | 'manager',
  _reviewStatus: PerformanceReviewStatus,
  _cycleStatus: PerformanceCycleStatus,
): boolean {
  throw new Error('not implemented');
}

export function questionsFor(
  _spec: PerformanceTemplateSpec,
  _kind: WritablePartKind,
): PerformanceTemplateSpec['sections'][number]['questions'] {
  throw new Error('not implemented');
}

export function checkAnswers(
  _spec: PerformanceTemplateSpec,
  _kind: WritablePartKind,
  _answers: ReviewAnswers,
): void {
  throw new Error('not implemented');
}

export function missingRequired(
  _spec: PerformanceTemplateSpec,
  _kind: WritablePartKind,
  _answers: ReviewAnswers,
): string[] {
  throw new Error('not implemented');
}

export function checkScore(
  _spec: PerformanceTemplateSpec,
  _value: number,
  _label: string,
): string {
  throw new Error('not implemented');
}
