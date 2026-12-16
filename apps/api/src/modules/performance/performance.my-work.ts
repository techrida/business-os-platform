import {
  performanceCycles,
  performanceReviewParts,
  performanceReviews,
  scoped,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, inArray, isNotNull, lt, or } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { PerformanceCaller } from './performance.caller';
import {
  FEEDBACK_PHASES,
  REVIEW_OPEN_STATUSES,
  WRITING_PHASES,
} from './reviews/review-rules';
import { PerformanceReviewsService } from './reviews/reviews.service';

@Injectable()
export class PerformanceTileProvider implements MyWorkProvider {
  readonly key = 'performance' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
  ) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null || !can(principal, 'performance.read').allowed) return null;
    const { scope, actor } = this.caller.current();
    const today = this.reviews.today();

    const { selfDue, managerDue, feedbackDue } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [selfRow] = await tx
          .select({ n: count() })
          .from(performanceReviews)
          .innerJoin(
            performanceCycles,
            and(
              eq(performanceCycles.tenantId, performanceReviews.tenantId),
              eq(performanceCycles.organizationId, performanceReviews.organizationId),
              eq(performanceCycles.id, performanceReviews.cycleId),
            ),
          )
          .where(
            scoped(scope).where(
              performanceReviews,
              and(
                eq(performanceReviews.employeeId, employeeId),
                eq(performanceReviews.status, 'not_started'),
                inArray(performanceCycles.status, [...WRITING_PHASES]),
              ),
            ),
          );

        const [mgrRow] = await tx
          .select({ n: count() })
          .from(performanceReviews)
          .innerJoin(
            performanceCycles,
            and(
              eq(performanceCycles.tenantId, performanceReviews.tenantId),
              eq(performanceCycles.organizationId, performanceReviews.organizationId),
              eq(performanceCycles.id, performanceReviews.cycleId),
            ),
          )
          .where(
            scoped(scope).where(
              performanceReviews,
              and(
                eq(performanceReviews.managerEmployeeId, employeeId),
                inArray(performanceReviews.status, ['not_started', 'self_submitted']),
                inArray(performanceCycles.status, [...WRITING_PHASES]),
                or(
                  eq(performanceReviews.status, 'self_submitted'),
                  and(isNotNull(performanceCycles.selfDue), lt(performanceCycles.selfDue, today)),
                ),
              ),
            ),
          );

        const [fbRow] = await tx
          .select({ n: count() })
          .from(performanceReviewParts)
          .innerJoin(
            performanceReviews,
            and(
              eq(performanceReviews.tenantId, performanceReviewParts.tenantId),
              eq(performanceReviews.organizationId, performanceReviewParts.organizationId),
              eq(performanceReviews.id, performanceReviewParts.reviewId),
            ),
          )
          .innerJoin(
            performanceCycles,
            and(
              eq(performanceCycles.tenantId, performanceReviews.tenantId),
              eq(performanceCycles.organizationId, performanceReviews.organizationId),
              eq(performanceCycles.id, performanceReviews.cycleId),
            ),
          )
          .where(
            scoped(scope).where(
              performanceReviewParts,
              and(
                eq(performanceReviewParts.authorEmployeeId, employeeId),
                eq(performanceReviewParts.partKind, 'pm_feedback'),
                eq(performanceReviewParts.status, 'draft'),
                inArray(performanceReviews.status, [...REVIEW_OPEN_STATUSES]),
                inArray(performanceCycles.status, [...FEEDBACK_PHASES]),
              ),
            ),
          );

        return {
          selfDue: Number(selfRow?.n ?? 0),
          managerDue: Number(mgrRow?.n ?? 0),
          feedbackDue: Number(fbRow?.n ?? 0),
        };
      },
      READ_ONLY,
    );

    const total = selfDue + managerDue + feedbackDue;
    const headline = total === 0 ? null : `${total} to do`;
    const lines: string[] = [];
    if (selfDue > 0) lines.push('Your self-review is waiting');
    if (managerDue > 0) {
      lines.push(
        managerDue === 1
          ? '1 manager evaluation is waiting'
          : `${managerDue} manager evaluations are waiting`,
      );
    }
    if (feedbackDue > 0) {
      lines.push(
        feedbackDue === 1
          ? '1 feedback request is waiting'
          : `${feedbackDue} feedback requests are waiting`,
      );
    }

    return {
      key: 'performance',
      title: 'Performance',
      headline,
      lines: lines.slice(0, 3),
      links: [{ label: 'My reviews', href: '/performance' }],
    };
  }
}
