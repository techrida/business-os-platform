// Visibility rules for performance reviews (P7 unit H25; ledger names/people/api.md 12c).
import type { PerformanceReviewStatus } from '@bos/contracts';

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

export function canReadReview(_v: ReviewViewer): boolean {
  throw new Error('not implemented');
}

export function visiblePartsFor<P extends VisiblePartInput>(
  _v: ReviewViewer,
  _reviewStatus: PerformanceReviewStatus,
  _parts: readonly P[],
): P[] {
  throw new Error('not implemented');
}

export function seesRatings(_v: ReviewViewer, _reviewStatus: PerformanceReviewStatus): boolean {
  throw new Error('not implemented');
}

export function seesGoals(_v: ReviewViewer): boolean {
  throw new Error('not implemented');
}

export function seesManagerScores(_v: ReviewViewer, _reviewStatus: PerformanceReviewStatus): boolean {
  throw new Error('not implemented');
}

export function seesAttachments(_v: ReviewViewer): boolean {
  throw new Error('not implemented');
}
