import { performanceReviewParts, performanceReviews } from '@bos/db';
import { and, eq, exists, inArray, or, sql, type SQL } from 'drizzle-orm';

export type ReviewListView = 'mine' | 'team' | 'feedback';

/**
 * Rows of `performance_reviews` the caller reaches through `views`: `mine` (the caller's own reviews), `team` (the
 * caller is the review manager, or the employee is one of `directReportIds`), `feedback` (the caller authored a
 * pm_feedback part). `me` null reaches nothing. Tenant and entity are filtered by the caller with `scoped`.
 */
export function reviewReachWhere(
  _me: string | null,
  _directReportIds: readonly string[],
  _views: readonly ReviewListView[],
): SQL {
  void performanceReviewParts;
  void performanceReviews;
  void and;
  void eq;
  void exists;
  void inArray;
  void or;
  void sql;
  throw new Error('not implemented');
}
