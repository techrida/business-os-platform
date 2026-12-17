import type { PerformanceReviewDto, PerformanceTemplateSpec } from '@bos/contracts';

export const REVIEW_TEST_SPEC: PerformanceTemplateSpec = {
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

export function makePerformanceReview(
  over: Partial<PerformanceReviewDto> = {},
): PerformanceReviewDto {
  return {
    id: '00000000-0000-4000-8000-0000000000d1',
    cycleId: '00000000-0000-4000-8000-0000000000c1',
    cycleName: 'Annual review 2026',
    cycleStatus: 'self_review',
    employee: {
      id: '00000000-0000-4000-8000-0000000000e1',
      employeeNo: 'E-001',
      displayName: 'Anita Break',
      userId: null,
    },
    manager: null,
    status: 'not_started',
    spec: REVIEW_TEST_SPEC,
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
    ...over,
  };
}
