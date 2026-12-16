import { performanceReviewParts, performanceReviews } from '@bos/db';
import { and, eq, exists, inArray, or, sql, type SQL } from 'drizzle-orm';

export type ReviewListView = 'mine' | 'team' | 'feedback';

/**
 * Rows of `performance_reviews` the caller reaches through `views`: `mine` (the caller's own reviews), `team` (the
 * caller is the review manager, or the employee is one of `directReportIds`), `feedback` (the caller authored a
 * pm_feedback part). `me` null reaches nothing. Tenant and entity are filtered by the caller with `scoped`.
 */
export function reviewReachWhere(
  me: string | null,
  directReportIds: readonly string[],
  views: readonly ReviewListView[],
): SQL {
  if (me === null || views.length === 0) return sql`false`;
  const parts: SQL[] = views.map((view) => {
    switch (view) {
      case 'mine':
        return eq(performanceReviews.employeeId, me);
      case 'team':
        return or(
          eq(performanceReviews.managerEmployeeId, me),
          directReportIds.length > 0
            ? inArray(performanceReviews.employeeId, [...directReportIds])
            : sql`false`,
        )!;
      case 'feedback':
        return exists(
          sql`(SELECT 1 FROM ${performanceReviewParts}
               WHERE ${performanceReviewParts.tenantId} = ${performanceReviews.tenantId}
                 AND ${performanceReviewParts.organizationId} = ${performanceReviews.organizationId}
                 AND ${performanceReviewParts.reviewId} = ${performanceReviews.id}
                 AND ${performanceReviewParts.partKind} = 'pm_feedback'
                 AND ${performanceReviewParts.authorEmployeeId} = ${me})`,
        );
    }
  });
  return parts.length === 1 ? parts[0]! : or(...parts)!;
}
