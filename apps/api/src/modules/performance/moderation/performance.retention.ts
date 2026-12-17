import {
  documents,
  performanceCycles,
  performanceReviewParts,
  performanceReviews,
  scoped,
} from '@bos/db';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';

import { DocumentsService } from '../../../platform/documents/documents.service';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { RetentionHandler } from '../../people-retention/retention.ports';
import { PERFORMANCE_REVIEW_OWNER_TYPE } from '../reviews/performance-review-document.policy';

export const PERFORMANCE_PURGE_BATCH = 500;

@Injectable()
export class PerformanceReviewsRetentionHandler implements RetentionHandler {
  readonly key = 'performance.reviews';
  readonly dataClass = 'performance_reviews' as const;

  constructor(private readonly documents: DocumentsService) {}

  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const closedBefore = and(
      eq(performanceCycles.status, 'closed'),
      sql`(${performanceCycles.closedAt} AT TIME ZONE 'Asia/Kathmandu')::date < ${cutOff}::date`,
    );
    const p = performanceReviewParts;
    const r = performanceReviews;
    const c = performanceCycles;
    const parts = await tx
      .select({ id: p.id })
      .from(p)
      .innerJoin(
        r,
        and(
          eq(r.tenantId, p.tenantId),
          eq(r.organizationId, p.organizationId),
          eq(r.id, p.reviewId),
        ),
      )
      .innerJoin(
        c,
        and(
          eq(c.tenantId, r.tenantId),
          eq(c.organizationId, r.organizationId),
          eq(c.id, r.cycleId),
        ),
      )
      .where(scoped(scope).where(p, and(isNull(p.answersPurgedAt), closedBefore)))
      .orderBy(asc(p.id))
      .limit(PERFORMANCE_PURGE_BATCH);
    if (parts.length > 0) {
      const now = new Date();
      await tx
        .update(p)
        .set({ answers: null, answersPurgedAt: now, updatedAt: now })
        .where(
          scoped(scope).where(
            p,
            inArray(
              p.id,
              parts.map(({ id }) => id),
            ),
          ),
        );
    }

    const docs = await tx
      .select({ id: documents.id })
      .from(documents)
      .innerJoin(
        r,
        and(
          eq(r.tenantId, documents.tenantId),
          eq(r.organizationId, documents.organizationId),
          eq(r.id, documents.ownerId),
        ),
      )
      .innerJoin(
        c,
        and(
          eq(c.tenantId, r.tenantId),
          eq(c.organizationId, r.organizationId),
          eq(c.id, r.cycleId),
        ),
      )
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.ownerType, PERFORMANCE_REVIEW_OWNER_TYPE),
            isNull(documents.removedAt),
            closedBefore,
          ),
        ),
      )
      .orderBy(asc(documents.id))
      .limit(PERFORMANCE_PURGE_BATCH);
    for (const doc of docs) await this.documents.purgeBytes(tx, scope, doc.id);
    return parts.length + docs.length;
  }
}
