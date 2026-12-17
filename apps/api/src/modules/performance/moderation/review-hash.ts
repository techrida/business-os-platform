import type { ReviewAnswers } from '@bos/contracts';

import { canonicalSha256 } from '../../../platform/hashing/canonical-json';

export interface ReviewHashInput {
  review: {
    id: string;
    cycleId: string;
    employeeId: string;
    managerEmployeeId: string | null;
    managerRating: string | null;
    finalRating: string | null;
    moderationNote: string | null;
    moderatedAt: string | null;
    releasedAt: string | null;
    acknowledgedAt: string | null;
    acknowledgementComment: string | null;
    employeeDisagrees: boolean;
    finaliseReason: string | null;
  };
  parts: {
    id: string;
    partKind: 'self' | 'manager' | 'pm_feedback' | 'addendum';
    authorEmployeeId: string;
    projectId: string | null;
    answers: ReviewAnswers | null;
    submittedAt: string | null;
  }[];
  goals: {
    id: string;
    title: string;
    measure: string | null;
    target: string | null;
    weight: string | null;
    status: 'proposed' | 'agreed' | 'dropped';
    selfScore: string | null;
    managerScore: string | null;
    sortOrder: number;
  }[];
}

/** The input with parts and goals sorted by id (ascending, plain string order). Pure; does not change the input. */
export function normaliseReviewHashInput(input: ReviewHashInput): ReviewHashInput {
  const byId = <T extends { id: string }>(a: T, b: T): number =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return {
    review: { ...input.review },
    parts: [...input.parts].sort(byId),
    goals: [...input.goals].sort(byId),
  };
}

/** SHA-256, lower-case hex (64 characters), of canonicalJson(normaliseReviewHashInput(input)). */
export function reviewContentSha256(input: ReviewHashInput): string {
  return canonicalSha256(normaliseReviewHashInput(input)).toString('hex');
}
