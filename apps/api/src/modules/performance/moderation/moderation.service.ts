import type {
  AcknowledgeReviewBody,
  AddReviewAddendumBody,
  FinaliseReviewBody,
  ModerateReviewBody,
  PerformanceReviewDto,
} from '@bos/contracts';
import { ADDENDUM_NOTE_KEY } from '@bos/contracts';
import { performanceReviewParts, performanceReviews, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { PerformanceCaller } from '../performance.caller';
import { checkScore } from '../reviews/review-rules';
import {
  badRequest,
  partNotWritable,
  reviewNotFound,
  reviewStatusInvalid,
  staleVersion,
} from '../reviews/reviews.errors';
import { PerformanceReviewsService } from '../reviews/reviews.service';
import type { ReviewViewer } from '../reviews/review-visibility';
import { finaliseReasonRequired, moveAllowed, checkAddendumAnswers } from './moderation.rules';
import { PerformanceFinaliseService } from './review-finalise.service';
import { PerformanceReleaseService } from './review-release.service';

type PeopleVersionBody = { expectedVersion: number };

@Injectable()
export class PerformanceModerationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
    private readonly finaliser: PerformanceFinaliseService,
    private readonly releaser: PerformanceReleaseService,
  ) {}

  moderate(id: string, body: ModerateReviewBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      const r = bundle.review;
      if (!moveAllowed('moderate', r.status, bundle.cycle.status)) throw reviewStatusInvalid();
      if (body.expectedVersion !== r.version) throw staleVersion();
      if (r.managerRating === null)
        throw badRequest('The manager evaluation has no rating to moderate.');
      const finalRating =
        body.finalRating == null
          ? r.managerRating
          : checkScore(bundle.spec, body.finalRating, 'The final rating');
      const note = body.moderationNote?.trim() || null;
      if (finalRating !== r.managerRating && note === null) {
        throw badRequest('Add a moderation note when you change the rating.');
      }
      await tx
        .update(performanceReviews)
        .set({
          status: 'moderated',
          finalRating,
          moderationNote: note,
          moderatedAt: this.reviews.now(),
          version: r.version + 1,
          updatedAt: this.reviews.now(),
        })
        .where(
          scoped(scope).where(
            performanceReviews,
            and(eq(performanceReviews.id, id), eq(performanceReviews.version, r.version)),
          ),
        );
      return this.reload(tx, scope, id, viewer);
    });
  }

  release(id: string, body: PeopleVersionBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      const r = bundle.review;
      if (!moveAllowed('release', r.status, bundle.cycle.status)) throw reviewStatusInvalid();
      if (body.expectedVersion !== r.version) throw staleVersion();
      const actorName = await this.releaser.actorNameFor(tx, scope, principal.userId);
      if (!(await this.releaser.releaseInTx(tx, scope, id, actorName, this.reviews.now())))
        throw reviewStatusInvalid();
      return this.reload(tx, scope, id, viewer);
    });
  }

  acknowledge(id: string, body: AcknowledgeReviewBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      const r = bundle.review;
      if (!viewer.isEmployee)
        throw partNotWritable('Only the employee can acknowledge this review.');
      if (!moveAllowed('acknowledge', r.status, bundle.cycle.status)) throw reviewStatusInvalid();
      if (body.expectedVersion !== r.version) throw staleVersion();
      const now = this.reviews.now();
      await tx
        .update(performanceReviews)
        .set({
          status: 'acknowledged',
          acknowledgedAt: now,
          acknowledgementComment: body.comment?.trim() || null,
          employeeDisagrees: body.disagrees,
          version: r.version + 1,
          updatedAt: now,
        })
        .where(
          scoped(scope).where(
            performanceReviews,
            and(eq(performanceReviews.id, id), eq(performanceReviews.version, r.version)),
          ),
        );
      return this.reload(tx, scope, id, viewer);
    });
  }

  finalise(id: string, body: FinaliseReviewBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      const r = bundle.review;
      if (!moveAllowed('finalise', r.status, bundle.cycle.status)) throw reviewStatusInvalid();
      if (body.expectedVersion !== r.version) throw staleVersion();
      if (r.status === 'released' && body.reason === undefined) throw finaliseReasonRequired();
      await this.finaliser.finaliseInTx(tx, scope, id, body.reason ?? null, this.reviews.now());
      return this.reload(tx, scope, id, viewer);
    });
  }

  addAddendum(id: string, body: AddReviewAddendumBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      if (!moveAllowed('addendum', bundle.review.status, bundle.cycle.status))
        throw reviewStatusInvalid();
      if (viewer.employeeId === null)
        throw partNotWritable('You need an employee record in this company to add an addendum.');
      checkAddendumAnswers(bundle.spec, body.answers);
      await tx.insert(performanceReviewParts).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        reviewId: id,
        partKind: 'addendum',
        authorEmployeeId: viewer.employeeId,
        projectId: null,
        answers: { ...body.answers, [ADDENDUM_NOTE_KEY]: { rating: null, text: body.note } },
        status: 'submitted',
        submittedAt: this.reviews.now(),
      });
      return this.reload(tx, scope, id, viewer);
    });
  }

  private async reload(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    viewer: ReviewViewer,
  ): Promise<PerformanceReviewDto> {
    const bundle = await this.reviews.loadBundle(tx, scope, id, null);
    if (!bundle) throw reviewNotFound();
    return this.reviews.toDto(tx, scope, bundle, viewer);
  }
}
