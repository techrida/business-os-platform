import { ConflictException } from '@nestjs/common';

import type {
  PerformanceCycleStatus,
  PerformanceReviewStatus,
  PerformanceTemplateSpec,
  ReviewAnswers,
} from '@bos/contracts';
import { ADDENDUM_NOTE_KEY } from '@bos/contracts';
import { badRequest } from '../reviews/reviews.errors';

/** Cycle phases in which a review may be moderated and released (section 15 choice 3). */
export const MODERATION_PHASES: readonly PerformanceCycleStatus[] = ['moderation', 'released'];

export type ModerationMove = 'moderate' | 'release' | 'acknowledge' | 'finalise' | 'addendum';

/** True when `move` is allowed from the review status and cycle status (table below). */
export function moveAllowed(
  move: ModerationMove,
  reviewStatus: PerformanceReviewStatus,
  cycleStatus: PerformanceCycleStatus,
): boolean {
  switch (move) {
    case 'moderate':
      return reviewStatus === 'manager_submitted' && MODERATION_PHASES.includes(cycleStatus);
    case 'release':
      return reviewStatus === 'moderated' && MODERATION_PHASES.includes(cycleStatus);
    case 'acknowledge':
      return reviewStatus === 'released';
    case 'finalise':
      return reviewStatus === 'released' || reviewStatus === 'acknowledged';
    case 'addendum':
      return ['released', 'acknowledged', 'finalised'].includes(reviewStatus);
  }
}

/** Validates addendum answers against every question of the template (any section). Throws 400. */
export function checkAddendumAnswers(spec: PerformanceTemplateSpec, answers: ReviewAnswers): void {
  const byId = new Map(
    spec.sections
      .flatMap((section) => section.questions)
      .map((question) => [question.id, question]),
  );
  for (const [id, answer] of Object.entries(answers)) {
    if (id === ADDENDUM_NOTE_KEY)
      throw badRequest('The note is sent separately, not as an answer.');
    const question = byId.get(id);
    if (!question) throw badRequest(`Answer for an unknown question: ${id}`);
    if (question.kind === 'rating') {
      if (answer.text !== null)
        throw badRequest(`${question.label}: this question takes a rating, not text`);
      if (
        answer.rating === null ||
        !Number.isInteger(answer.rating) ||
        answer.rating < spec.ratingScale.min ||
        answer.rating > spec.ratingScale.max
      ) {
        throw badRequest(
          `${question.label}: choose a rating from ${spec.ratingScale.min} to ${spec.ratingScale.max}`,
        );
      }
    } else if (answer.rating !== null || answer.text === null || answer.text.trim() === '') {
      throw badRequest(`${question.label}: write the corrected text`);
    }
  }
}

export const finaliseReasonRequired = (): ConflictException => {
  return new ConflictException({
    code: 'finalise_reason_required',
    message: 'Give a reason to finalise a review the employee has not acknowledged.',
  });
};
