import type { ConflictException } from '@nestjs/common';

import type {
  PerformanceCycleStatus,
  PerformanceReviewStatus,
  PerformanceTemplateSpec,
  ReviewAnswers,
} from '@bos/contracts';

/** Cycle phases in which a review may be moderated and released (section 15 choice 3). */
export const MODERATION_PHASES: readonly PerformanceCycleStatus[] = ['moderation', 'released'];

export type ModerationMove = 'moderate' | 'release' | 'acknowledge' | 'finalise' | 'addendum';

/** True when `move` is allowed from the review status and cycle status (table below). */
export function moveAllowed(
  move: ModerationMove,
  reviewStatus: PerformanceReviewStatus,
  cycleStatus: PerformanceCycleStatus,
): boolean {
  throw new Error('not implemented');
}

/** Validates addendum answers against every question of the template (any section). Throws 400. */
export function checkAddendumAnswers(
  spec: PerformanceTemplateSpec,
  answers: ReviewAnswers,
): void {
  throw new Error('not implemented');
}

export const finaliseReasonRequired = (): ConflictException => {
  throw new Error('not implemented');
};
