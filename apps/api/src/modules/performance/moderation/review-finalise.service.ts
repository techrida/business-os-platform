import { performanceGoals, performanceReviewParts, performanceReviews, scoped } from '@bos/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { reviewNotFound, reviewStatusInvalid } from '../reviews/reviews.errors';
import { reviewContentSha256, type ReviewHashInput } from './review-hash';

@Injectable()
export class PerformanceFinaliseService {
  constructor(private readonly audit: AuditService) {}

  async hashInputOf(
    tx: DbTransaction,
    scope: TxScope,
    reviewId: string,
    finalisedAt: Date | null,
  ): Promise<ReviewHashInput | null> {
    const r = performanceReviews;
    const [row] = await tx
      .select({
        id: r.id,
        cycleId: r.cycleId,
        employeeId: r.employeeId,
        managerEmployeeId: r.managerEmployeeId,
        managerRating: r.managerRating,
        finalRating: r.finalRating,
        moderationNote: r.moderationNote,
        moderatedAt: r.moderatedAt,
        releasedAt: r.releasedAt,
        acknowledgedAt: r.acknowledgedAt,
        acknowledgementComment: r.acknowledgementComment,
        employeeDisagrees: r.employeeDisagrees,
        finaliseReason: r.finaliseReason,
      })
      .from(r)
      .where(scoped(scope).where(r, eq(r.id, reviewId)));
    if (!row) return null;
    const p = performanceReviewParts;
    const allParts = await tx
      .select({
        id: p.id,
        partKind: p.partKind,
        authorEmployeeId: p.authorEmployeeId,
        projectId: p.projectId,
        answers: p.answers,
        submittedAt: p.submittedAt,
      })
      .from(p)
      .where(scoped(scope).where(p, and(eq(p.reviewId, reviewId), eq(p.status, 'submitted'))));
    const parts = allParts
      .filter(
        (part) =>
          finalisedAt === null ||
          part.partKind !== 'addendum' ||
          (part.submittedAt !== null && part.submittedAt <= finalisedAt),
      )
      .map((part) => ({
        ...part,
        submittedAt: part.submittedAt?.toISOString() ?? null,
      }));
    const g = performanceGoals;
    const goals = await tx
      .select({
        id: g.id,
        title: g.title,
        measure: g.measure,
        target: g.target,
        weight: g.weight,
        status: g.status,
        selfScore: g.selfScore,
        managerScore: g.managerScore,
        sortOrder: g.sortOrder,
      })
      .from(g)
      .where(scoped(scope).where(g, eq(g.reviewId, reviewId)));
    return {
      review: {
        ...row,
        moderatedAt: row.moderatedAt?.toISOString() ?? null,
        releasedAt: row.releasedAt?.toISOString() ?? null,
        acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      },
      parts,
      goals,
    } satisfies ReviewHashInput;
  }

  async finaliseInTx(
    tx: DbTransaction,
    scope: TxScope,
    reviewId: string,
    reason: string | null,
    now: Date,
  ): Promise<string> {
    const r = performanceReviews;
    const [row] = await tx
      .select({ status: r.status })
      .from(r)
      .where(scoped(scope).where(r, eq(r.id, reviewId)))
      .for('update');
    if (!row) throw reviewNotFound();
    if (row.status !== 'released' && row.status !== 'acknowledged') throw reviewStatusInvalid();
    const input = await this.hashInputOf(tx, scope, reviewId, now);
    if (!input) throw reviewNotFound();
    input.review.finaliseReason = reason;
    const sha = reviewContentSha256(input);
    await tx
      .update(r)
      .set({
        status: 'finalised',
        finalisedAt: now,
        finaliseReason: reason,
        contentSha256: sha,
        version: sql`${r.version} + 1`,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          r,
          and(eq(r.id, reviewId), inArray(r.status, ['released', 'acknowledged'])),
        ),
      );
    await this.audit.record(tx, {
      action: 'performance.review.finalised',
      entityType: 'performance_reviews',
      entityId: reviewId,
      meta: { contentSha256: sha },
    });
    return sha;
  }
}
