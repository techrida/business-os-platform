// Visibility rules for performance reviews (P7 unit H25; ledger names/people/api.md 12c).
import type { PerformanceReviewStatus } from '@bos/contracts';

import { REVIEW_RELEASED_STATUSES } from './review-rules';

export interface ReviewViewer {
  /** The caller's employee row in the acting entity, or null. */
  employeeId: string | null;
  /** The caller is the review's employee. */
  isEmployee: boolean;
  /** The caller is the review manager (`manager_employee_id`). */
  isReviewManager: boolean;
  /** The caller is the employee's functional manager today. */
  isCurrentManager: boolean;
  /** The caller wrote, or was invited to write, a `pm_feedback` part of this review. */
  isProjectManager: boolean;
  /** The caller holds `performance.read` at `all`. */
  readsAll: boolean;
  /** The caller holds `performance.manage`. */
  manages: boolean;
}

export interface VisiblePartInput {
  partKind: 'self' | 'manager' | 'pm_feedback' | 'addendum';
  status: 'draft' | 'submitted';
  authorEmployeeId: string;
}

export function canReadReview(v: ReviewViewer): boolean {
  return (
    v.readsAll ||
    v.isEmployee ||
    v.isReviewManager ||
    v.isCurrentManager ||
    v.isProjectManager
  );
}

export function visiblePartsFor<P extends VisiblePartInput>(
  v: ReviewViewer,
  reviewStatus: PerformanceReviewStatus,
  parts: readonly P[],
): P[] {
  const isManager = v.isReviewManager || v.isCurrentManager;
  const released = REVIEW_RELEASED_STATUSES.includes(reviewStatus);
  return parts.filter((part) => {
    if (v.readsAll) return true;
    if (
      isManager &&
      (part.partKind === 'manager' ||
        part.partKind === 'pm_feedback' ||
        part.partKind === 'addendum' ||
        (part.partKind === 'self' && part.status === 'submitted'))
    ) {
      return true;
    }
    if (
      v.isEmployee &&
      (part.partKind === 'self' ||
        (released && (part.partKind === 'manager' || part.partKind === 'addendum')))
    ) {
      return true;
    }
    if (
      v.isProjectManager &&
      part.partKind === 'pm_feedback' &&
      part.authorEmployeeId === v.employeeId
    ) {
      return true;
    }
    return false;
  });
}

export function seesRatings(v: ReviewViewer, reviewStatus: PerformanceReviewStatus): boolean {
  return (
    v.readsAll ||
    v.isReviewManager ||
    v.isCurrentManager ||
    (v.isEmployee && REVIEW_RELEASED_STATUSES.includes(reviewStatus))
  );
}

export function seesGoals(v: ReviewViewer): boolean {
  return v.readsAll || v.isEmployee || v.isReviewManager || v.isCurrentManager;
}

export function seesManagerScores(v: ReviewViewer, reviewStatus: PerformanceReviewStatus): boolean {
  return (
    v.readsAll ||
    v.isReviewManager ||
    v.isCurrentManager ||
    (v.isEmployee && REVIEW_RELEASED_STATUSES.includes(reviewStatus))
  );
}

export function seesAttachments(v: ReviewViewer): boolean {
  return seesGoals(v);
}
