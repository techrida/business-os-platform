import type {
  PerformanceReviewDto,
  PerformanceReviewPartDto,
  PerformanceTemplateSpec,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { reviewActionsFor, type ReviewActions } from './review-actions';

const EMP = '11111111-1111-4111-8111-111111111111';
const MGR = '22222222-2222-4222-8222-222222222222';
const CUR = '33333333-3333-4333-8333-333333333333';
const PM = '44444444-4444-4444-8444-444444444444';
const HR = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const P1 = '77777777-7777-4777-8777-777777777777';
const REVIEW = '88888888-8888-4888-8888-888888888888';
const CYCLE = '99999999-9999-4999-8999-999999999999';
const AT = '2026-12-07T06:00:00.000Z';

const ref = (id: string, name: string) => ({
  id,
  employeeNo: 'E-001',
  displayName: name,
  userId: null,
});

const SPEC: PerformanceTemplateSpec = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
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
      ],
    },
  ],
  goalsEnabled: true,
};

function part(
  over: Partial<PerformanceReviewPartDto> & Pick<PerformanceReviewPartDto, 'partKind' | 'author'>,
): PerformanceReviewPartDto {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    projectId: null,
    projectName: null,
    answers: null,
    status: 'draft',
    submittedAt: null,
    version: 1,
    ...over,
  };
}

function review(over: Partial<PerformanceReviewDto> = {}): PerformanceReviewDto {
  return {
    id: REVIEW,
    cycleId: CYCLE,
    cycleName: 'Annual review 2026',
    cycleStatus: 'self_review',
    employee: ref(EMP, 'Anita Break'),
    manager: ref(MGR, 'Bikash Manager'),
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
    ...over,
  };
}

const pmDraft = part({
  partKind: 'pm_feedback',
  author: ref(PM, 'Prakash PM'),
  projectId: P1,
  projectName: 'Project P1',
});

const NONE: ReviewActions = {
  selfForm: false,
  managerForm: false,
  pmFormProjectIds: [],
  goalsRole: null,
  canInvite: false,
};

describe('reviewActionsFor', () => {
  it.each<[string, PerformanceReviewDto, string | null, boolean, boolean, Partial<ReviewActions>]>([
    [
      'employee on not_started in self_review',
      review(),
      EMP,
      false,
      false,
      { selfForm: true, goalsRole: 'employee' },
    ],
    [
      'employee on not_started in manager_review',
      review({ cycleStatus: 'manager_review' }),
      EMP,
      false,
      false,
      { selfForm: true, goalsRole: 'employee' },
    ],
    [
      'review manager on self_submitted',
      review({ status: 'self_submitted' }),
      MGR,
      false,
      false,
      { managerForm: true, goalsRole: 'manager', canInvite: true },
    ],
    [
      'current manager who is not the snapshot',
      review({ status: 'self_submitted' }),
      CUR,
      false,
      false,
      NONE,
    ],
    [
      'PM with a draft feedback part in moderation',
      review({
        status: 'self_submitted',
        cycleStatus: 'moderation',
        parts: [pmDraft],
      }),
      PM,
      false,
      false,
      { pmFormProjectIds: [P1] },
    ],
    [
      'HR with manage on a review with no manager',
      review({ manager: null }),
      HR,
      true,
      true,
      { managerForm: true, canInvite: true },
    ],
    [
      'any viewer in manager_submitted for goals',
      review({ status: 'manager_submitted', cycleStatus: 'manager_review' }),
      EMP,
      false,
      false,
      NONE,
    ],
    [
      'manager who is not the review manager cannot write the manager form',
      review({ status: 'self_submitted' }),
      OTHER,
      true,
      true,
      { canInvite: true },
    ],
    [
      'manager part authored by someone else keeps the manager form closed',
      review({
        status: 'self_submitted',
        parts: [part({ partKind: 'manager', author: ref(OTHER, 'Other Manager') })],
      }),
      MGR,
      false,
      false,
      { goalsRole: 'manager', canInvite: true },
    ],
  ])('G4 %s', (_name, reviewValue, viewerEmployeeId, canManage, readsAll, expected) => {
    expect(reviewActionsFor(reviewValue, viewerEmployeeId, canManage, readsAll)).toEqual({
      ...NONE,
      ...expected,
    });
  });
});
