import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  PERFORMANCE_CYCLE_STATUSES,
  PERFORMANCE_REVIEW_STATUSES,
  type PerformanceCycleStatus,
  type PerformanceReviewStatus,
  type PerformanceTemplateSpec,
  type ReviewAnswers,
} from '@bos/contracts';
import { REVIEW_RELEASED_STATUSES } from '../reviews/review-rules.js';
import {
  checkAddendumAnswers,
  MODERATION_PHASES,
  moveAllowed,
  type ModerationMove,
} from './moderation.rules.js';

const SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Well below expectations' },
      { value: 2, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 4, label: 'Above expectations' },
      { value: 5, label: 'Well above expectations' },
    ],
  },
  sections: [
    {
      id: 'overall',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        {
          id: 'overall_rating',
          label: 'Overall rating',
          kind: 'rating',
          required: true,
          weight: null,
        },
        {
          id: 'highlights',
          label: 'Highlights of the period',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
    {
      id: 'project_work',
      title: 'Project work',
      answeredBy: ['pm_feedback'],
      questions: [
        {
          id: 'collaboration',
          label: 'How was working together?',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
  ],
  goalsEnabled: true,
};

const MOVE_CASES: readonly {
  move: ModerationMove;
  reviewStatuses: readonly PerformanceReviewStatus[];
  cycleStatuses: readonly PerformanceCycleStatus[];
}[] = [
  { move: 'moderate', reviewStatuses: ['manager_submitted'], cycleStatuses: MODERATION_PHASES },
  { move: 'release', reviewStatuses: ['moderated'], cycleStatuses: MODERATION_PHASES },
  {
    move: 'acknowledge',
    reviewStatuses: ['released'],
    cycleStatuses: PERFORMANCE_CYCLE_STATUSES,
  },
  {
    move: 'finalise',
    reviewStatuses: ['released', 'acknowledged'],
    cycleStatuses: PERFORMANCE_CYCLE_STATUSES,
  },
  {
    move: 'addendum',
    reviewStatuses: REVIEW_RELEASED_STATUSES,
    cycleStatuses: PERFORMANCE_CYCLE_STATUSES,
  },
];

function expectBadRequest(answers: ReviewAnswers, message: string): void {
  let error: unknown;
  try {
    checkAddendumAnswers(SPEC, answers);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(BadRequestException);
  if (!(error instanceof BadRequestException)) {
    throw new Error(`expected a 400 bad request: ${message}`);
  }
  expect(error.getStatus()).toBe(400);
  expect(error.getResponse()).toMatchObject({ code: 'bad_request', message });
}

describe('performance review moderation rules', () => {
  it.each(MOVE_CASES)(
    'R2 $move follows the status table',
    ({ move, reviewStatuses, cycleStatuses }) => {
      expect(MODERATION_PHASES).toEqual(['moderation', 'released']);
      for (const reviewStatus of reviewStatuses) {
        for (const cycleStatus of cycleStatuses) {
          expect(moveAllowed(move, reviewStatus, cycleStatus)).toBe(true);
        }
      }

      const invalidReviewStatus = PERFORMANCE_REVIEW_STATUSES.find(
        (status) => !reviewStatuses.includes(status),
      );
      const representativeCycle = cycleStatuses[0];
      if (invalidReviewStatus === undefined || representativeCycle === undefined) {
        throw new Error(`invalid test row for ${move}`);
      }
      expect(moveAllowed(move, invalidReviewStatus, representativeCycle)).toBe(false);
      if (move === 'moderate' || move === 'release') {
        expect(moveAllowed(move, reviewStatuses[0]!, 'manager_review')).toBe(false);
      }
    },
  );

  it('R2 rejects malformed addendum answers with a 400 and the specified message', () => {
    expectBadRequest(
      { _note: { rating: null, text: 'sent separately' } },
      'The note is sent separately, not as an answer.',
    );
    expectBadRequest(
      { unknown: { rating: null, text: 'x' } },
      'Answer for an unknown question: unknown',
    );
    expectBadRequest(
      { overall_rating: { rating: 6, text: null } },
      'Overall rating: choose a rating from 1 to 5',
    );
    expectBadRequest(
      { overall_rating: { rating: null, text: 'x' } },
      'Overall rating: this question takes a rating, not text',
    );
    expectBadRequest(
      { highlights: { rating: null, text: '  ' } },
      'Highlights of the period: write the corrected text',
    );
  });

  it('R2 accepts corrected text and an in-range rating', () => {
    expect(() =>
      checkAddendumAnswers(SPEC, {
        highlights: { rating: null, text: 'Fixed' },
        overall_rating: { rating: 5, text: null },
      }),
    ).not.toThrow();
  });

  it('accepts a corrected answer from any template section', () => {
    expect(() =>
      checkAddendumAnswers(SPEC, {
        collaboration: { rating: null, text: 'Clear handoff and regular updates' },
      }),
    ).not.toThrow();
  });
});
