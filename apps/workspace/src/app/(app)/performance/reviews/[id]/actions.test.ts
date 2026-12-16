import type { PerformanceTemplateSpec } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  getPerformanceReview: vi.fn(),
  saveReviewPart: vi.fn(),
  submitReviewPart: vi.fn(),
  putReviewGoals: vi.fn(),
  inviteProjectManager: vi.fn(),
  moderateReview: vi.fn(),
  releaseReview: vi.fn(),
  acknowledgeReview: vi.fn(),
  finaliseReview: vi.fn(),
  addReviewAddendum: vi.fn(),
}));
vi.mock('@/lib/api-performance', () => api);

const { reviewPartAction, saveGoalsAction, moderateAction, finaliseAction, acknowledgeAction } =
  await import('./actions');
const { initialReviewFormState } = await import('./_lib/state');

const REVIEW = '00000000-0000-4000-8000-0000000000d1';
const EMP = '00000000-0000-4000-8000-0000000000e1';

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
  ],
  goalsEnabled: true,
};

const EMPLOYEE = { id: EMP, employeeNo: 'E-001', displayName: 'Anita Break', userId: null };
const review = {
  id: REVIEW,
  cycleId: '00000000-0000-4000-8000-0000000000c1',
  cycleName: 'Annual review 2026',
  cycleStatus: 'self_review',
  employee: EMPLOYEE,
  manager: null,
  status: 'not_started',
  spec: SPEC,
  parts: [],
  goals: [],
  attachmentDocumentIds: [],
  releasedAt: null,
  acknowledgedAt: null,
  acknowledgementComment: null,
  employeeDisagrees: false,
  finalisedAt: null,
  contentSha256: null,
  version: 1,
};

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const conflict = (code: string, message: string) =>
  new ApiError(409, message, {
    error: { code, message, correlationId: 'c1' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  api.getPerformanceReview.mockResolvedValue(review);
});

describe('review actions', () => {
  it('PA1 submit saves first, then submits with the new part version', async () => {
    api.saveReviewPart.mockResolvedValue({
      ...review,
      version: 2,
      parts: [
        {
          id: '00000000-0000-4000-8000-0000000000f1',
          partKind: 'self',
          author: EMPLOYEE,
          projectId: null,
          projectName: null,
          answers: {
            overall_rating: { rating: 4, text: null },
            highlights: { rating: null, text: 'Good work' },
          },
          status: 'draft',
          submittedAt: null,
          version: 2,
        },
      ],
    });
    api.submitReviewPart.mockResolvedValue({ ...review, status: 'self_submitted', version: 3 });

    const state = await reviewPartAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        kind: 'self',
        expectedVersion: '1',
        intent: 'submit',
        q_overall_rating: '',
        'q.overall_rating': '4',
        'q.highlights': 'Good work',
      }),
    );

    expect(bff.requireStaffSession).toHaveBeenCalledWith(`/performance/reviews/${REVIEW}`);
    expect(api.saveReviewPart).toHaveBeenCalledWith(session, REVIEW, 'self', {
      expectedVersion: 1,
      answers: {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: 'Good work' },
      },
    });
    expect(api.submitReviewPart).toHaveBeenCalledWith(session, REVIEW, 'self', {
      expectedVersion: 2,
    });
    expect(state).toEqual({ errors: {}, saved: 'Submitted.', count: 1 });
    expect(cache.revalidatePath).toHaveBeenCalledWith(`/performance/reviews/${REVIEW}`);
    expect(cache.revalidatePath).toHaveBeenCalledWith('/performance');

    api.submitReviewPart.mockRejectedValueOnce(
      conflict('review_answers_incomplete', 'Answer every required question before you submit.'),
    );
    const refused = await reviewPartAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        kind: 'self',
        expectedVersion: '1',
        intent: 'submit',
        'q.overall_rating': '4',
        'q.highlights': '',
      }),
    );
    expect(refused).toEqual({
      errors: {},
      error: 'Answer every required question before you submit.',
      count: 1,
    });
  });

  it('PA2 goals are parsed before they are sent', async () => {
    const bad = await saveGoalsAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        expectedVersion: '1',
        goals: '[{"title":""}]',
      }),
    );
    expect(api.putReviewGoals).not.toHaveBeenCalled();
    expect(bad).toEqual({
      errors: {},
      error: 'Check the goals: every goal needs a title, and numbers must be numbers.',
      count: 1,
    });

    const goals = [{ title: 'Ship intake form', status: 'proposed' }];
    api.putReviewGoals.mockResolvedValue([]);
    const state = await saveGoalsAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        expectedVersion: '1',
        goals: JSON.stringify(goals),
      }),
    );
    expect(api.putReviewGoals).toHaveBeenCalledWith(session, REVIEW, {
      expectedVersion: 1,
      goals: [{ title: 'Ship intake form', status: 'proposed' }],
    });
    expect(state).toEqual({ errors: {}, saved: 'Goals saved.', count: 1 });
    expect(cache.revalidatePath).toHaveBeenCalledWith(`/performance/reviews/${REVIEW}`);
  });

  it('PA3 moderates with an optional rating and requires a finalise reason only when the API asks', async () => {
    api.moderateReview.mockResolvedValue(review);
    const kept = await moderateAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        expectedVersion: '1',
        finalRating: '',
        moderationNote: ' Calibrated ',
      }),
    );
    expect(api.moderateReview).toHaveBeenCalledWith(session, REVIEW, {
      expectedVersion: 1,
      finalRating: null,
      moderationNote: 'Calibrated',
    });
    expect(kept.saved).toBe('Moderated.');

    api.moderateReview.mockClear();
    await moderateAction(
      initialReviewFormState,
      form({
        reviewId: REVIEW,
        expectedVersion: '1',
        finalRating: '3.5',
        moderationNote: 'Calibrated',
      }),
    );
    expect(api.moderateReview).toHaveBeenCalledWith(session, REVIEW, {
      expectedVersion: 1,
      finalRating: 3.5,
      moderationNote: 'Calibrated',
    });

    api.finaliseReview.mockRejectedValue(
      conflict('finalise_reason_required', 'A reason is required before acknowledgement.'),
    );
    const refused = await finaliseAction(
      initialReviewFormState,
      form({ reviewId: REVIEW, expectedVersion: '1' }),
    );
    expect(refused.error).toBe(
      'Give a reason to finalise a review the employee has not acknowledged.',
    );
  });

  it('PA4 acknowledgement trims empty comments to null and sends the disagree tick', async () => {
    api.acknowledgeReview.mockResolvedValue(review);
    const state = await acknowledgeAction(
      initialReviewFormState,
      form({ reviewId: REVIEW, expectedVersion: '1', comment: '  ', disagrees: 'yes' }),
    );
    expect(api.acknowledgeReview).toHaveBeenCalledWith(session, REVIEW, {
      expectedVersion: 1,
      comment: null,
      disagrees: true,
    });
    expect(state.saved).toBe('Acknowledged.');
  });
});
