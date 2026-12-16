import type {
  InviteProjectManagerBody,
  PerformancePartKind,
  PerformanceReviewDto,
  ReviewProjectOptionDto,
  SaveReviewPartBody,
  SubmitReviewPartBody,
} from '@bos/contracts';
import {
  employeeManagerAssignments,
  employees,
  performanceReviewParts,
  performanceReviews,
  projects,
  projectTeamMembers,
  scoped,
  timesheetEntries,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PerformanceCaller } from '../performance.caller';
import {
  canInvite,
  canSavePart,
  canSubmitPart,
  checkAnswers,
  checkScore,
  managerSubmitTooEarly,
  missingRequired,
  type PartGate,
} from './review-rules';
import type { ReviewViewer } from './review-visibility';
import {
  answersIncomplete,
  badRequest,
  notProjectManager,
  partNotWritable,
  reviewStatusInvalid,
  staleVersion,
} from './reviews.errors';
import { employeeRef, PerformanceReviewsService, type ReviewBundle } from './reviews.service';

type PartRow = typeof performanceReviewParts.$inferSelect;

function isAuthorUniqueConflict(error: unknown): boolean {
  const err = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  const pg = err?.cause ?? err;
  return pg?.code === '23505' && pg?.constraint === 'performance_review_parts_author_unique';
}

async function mapPartUniqueConflict<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isAuthorUniqueConflict(error)) throw staleVersion();
    throw error;
  }
}

@Injectable()
export class PerformanceReviewPartsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
    private readonly notify: NotifyService,
  ) {}

  private async target(
    tx: DbTransaction,
    scope: TxScope,
    bundle: ReviewBundle,
    viewer: ReviewViewer,
    kind: PerformancePartKind,
    projectId: string | null | undefined,
  ): Promise<{ row: PartRow | null; authorEmployeeId: string }> {
    const review = bundle.review;
    if (kind === 'addendum') throw partNotWritable();

    if (kind === 'self') {
      if (projectId !== undefined && projectId !== null) {
        throw badRequest('Only project manager feedback names a project.');
      }
      if (!viewer.isEmployee) throw partNotWritable();
      const [row] = await tx
        .select()
        .from(performanceReviewParts)
        .where(
          scoped(scope).where(
            performanceReviewParts,
            and(
              eq(performanceReviewParts.reviewId, review.id),
              eq(performanceReviewParts.partKind, 'self'),
              eq(performanceReviewParts.authorEmployeeId, review.employeeId),
            ),
          ),
        )
        .for('update');
      return { row: row ?? null, authorEmployeeId: review.employeeId };
    }

    if (kind === 'manager') {
      if (projectId !== undefined && projectId !== null) {
        throw badRequest('Only project manager feedback names a project.');
      }
      const mayWrite =
        viewer.isReviewManager ||
        (review.managerEmployeeId === null &&
          viewer.manages &&
          viewer.readsAll &&
          viewer.employeeId !== null &&
          !viewer.isEmployee);
      if (!mayWrite || viewer.employeeId === null) throw partNotWritable();

      const [row] = await tx
        .select()
        .from(performanceReviewParts)
        .where(
          scoped(scope).where(
            performanceReviewParts,
            and(
              eq(performanceReviewParts.reviewId, review.id),
              eq(performanceReviewParts.partKind, 'manager'),
            ),
          ),
        )
        .for('update');
      if (row && row.authorEmployeeId !== viewer.employeeId) throw partNotWritable();
      return { row: row ?? null, authorEmployeeId: viewer.employeeId };
    }

    // kind === 'pm_feedback'
    if (projectId === undefined || projectId === null) {
      throw badRequest('Choose the project of this feedback.');
    }
    if (viewer.employeeId === null) {
      throw partNotWritable('You have not been asked for feedback on this project.');
    }
    const [row] = await tx
      .select()
      .from(performanceReviewParts)
      .where(
        scoped(scope).where(
          performanceReviewParts,
          and(
            eq(performanceReviewParts.reviewId, review.id),
            eq(performanceReviewParts.partKind, 'pm_feedback'),
            eq(performanceReviewParts.authorEmployeeId, viewer.employeeId),
            eq(performanceReviewParts.projectId, projectId),
          ),
        ),
      )
      .for('update');
    if (!row) {
      throw partNotWritable('You have not been asked for feedback on this project.');
    }
    return { row, authorEmployeeId: viewer.employeeId };
  }

  save(
    id: string,
    kind: PerformancePartKind,
    body: SaveReviewPartBody,
  ): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapPartUniqueConflict(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const { bundle, viewer } = await this.reviews.requireReadable(
          tx,
          scope,
          principal,
          id,
          'update',
        );
        const { review, cycle, spec } = bundle;
        const { row, authorEmployeeId } = await this.target(
          tx,
          scope,
          bundle,
          viewer,
          kind,
          body.projectId,
        );
        const gate: PartGate = {
          kind,
          reviewStatus: review.status,
          cycleStatus: cycle.status,
          partStatus: row?.status ?? null,
          today: this.reviews.today(),
          selfDue: cycle.selfDue,
        };
        if (!canSavePart(gate) || kind === 'addendum') throw partNotWritable();
        checkAnswers(spec, kind, body.answers);

        if (body.managerRating !== undefined) {
          if (kind !== 'manager') {
            throw badRequest('Only the manager evaluation carries a rating.');
          }
          const rating =
            body.managerRating === null
              ? null
              : checkScore(spec, body.managerRating, 'The rating');
          await tx
            .update(performanceReviews)
            .set({
              managerRating: rating,
              version: sql`${performanceReviews.version} + 1`,
              updatedAt: this.reviews.now(),
            })
            .where(scoped(scope).where(performanceReviews, eq(performanceReviews.id, id)));
        }

        if (row === null) {
          if (body.expectedVersion !== undefined) throw staleVersion();
          await tx.insert(performanceReviewParts).values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            reviewId: id,
            partKind: kind,
            authorEmployeeId,
            projectId: null,
            answers: body.answers,
          });
        } else {
          if (body.expectedVersion === undefined) throw staleVersion();
          await updateVersioned(tx, performanceReviewParts, row.id, body.expectedVersion, {
            answers: body.answers,
            updatedAt: this.reviews.now(),
          });
        }

        const reloaded = await this.reviews.loadBundle(tx, scope, id, null);
        return this.reviews.toDto(tx, scope, reloaded!, viewer);
      }),
    );
  }

  submit(
    id: string,
    kind: PerformancePartKind,
    body: SubmitReviewPartBody,
  ): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapPartUniqueConflict(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const { bundle, viewer } = await this.reviews.requireReadable(
          tx,
          scope,
          principal,
          id,
          'update',
        );
        const { review, cycle, spec } = bundle;
        const { row } = await this.target(tx, scope, bundle, viewer, kind, body.projectId);
        const gate: PartGate = {
          kind,
          reviewStatus: review.status,
          cycleStatus: cycle.status,
          partStatus: row?.status ?? null,
          today: this.reviews.today(),
          selfDue: cycle.selfDue,
        };
        if (row === null || kind === 'addendum') throw partNotWritable();
        if (!canSubmitPart(gate)) {
          throw managerSubmitTooEarly(gate)
            ? partNotWritable(
                'The manager evaluation can be submitted once the self-review is submitted or its due date has passed.',
              )
            : partNotWritable();
        }
        if (missingRequired(spec, kind, row.answers ?? {}).length > 0) {
          throw answersIncomplete();
        }
        if (kind === 'manager' && review.managerRating === null) {
          throw answersIncomplete();
        }

        await updateVersioned(tx, performanceReviewParts, row.id, body.expectedVersion, {
          status: 'submitted',
          submittedAt: this.reviews.now(),
          updatedAt: this.reviews.now(),
        });

        if (kind === 'self') {
          await tx
            .update(performanceReviews)
            .set({
              status: 'self_submitted',
              version: sql`${performanceReviews.version} + 1`,
              updatedAt: this.reviews.now(),
            })
            .where(
              scoped(scope).where(
                performanceReviews,
                and(
                  eq(performanceReviews.id, id),
                  eq(performanceReviews.status, 'not_started'),
                ),
              ),
            );
        } else if (kind === 'manager') {
          await tx
            .update(performanceReviews)
            .set({
              status: 'manager_submitted',
              version: sql`${performanceReviews.version} + 1`,
              updatedAt: this.reviews.now(),
            })
            .where(
              scoped(scope).where(
                performanceReviews,
                and(
                  eq(performanceReviews.id, id),
                  inArray(performanceReviews.status, ['not_started', 'self_submitted']),
                ),
              ),
            );
        }

        const reloaded = await this.reviews.loadBundle(tx, scope, id, null);
        return this.reviews.toDto(tx, scope, reloaded!, viewer);
      }),
    );
  }

  private async options(
    tx: DbTransaction,
    scope: TxScope,
    bundle: ReviewBundle,
  ): Promise<ReviewProjectOptionDto[]> {
    const userId = bundle.employee.userId;
    const projectIdSet = new Set<string>();

    if (userId !== null) {
      const teamRows = await tx
        .select({ projectId: projectTeamMembers.projectId })
        .from(projectTeamMembers)
        .where(scoped(scope).where(projectTeamMembers, eq(projectTeamMembers.userId, userId)));
      for (const r of teamRows) projectIdSet.add(r.projectId);

      const tsRows = await tx
        .selectDistinct({ projectId: timesheetEntries.projectId })
        .from(timesheetEntries)
        .where(
          scoped(scope).where(
            timesheetEntries,
            and(
              eq(timesheetEntries.userId, userId),
              isNotNull(timesheetEntries.projectId),
              gte(timesheetEntries.workDate, bundle.cycle.periodStart),
              lte(timesheetEntries.workDate, bundle.cycle.periodEnd),
            ),
          ),
        );
      for (const r of tsRows) if (r.projectId) projectIdSet.add(r.projectId);
    }

    const mgrAssignRows = await tx
      .select({ projectId: employeeManagerAssignments.projectId })
      .from(employeeManagerAssignments)
      .where(
        scoped(scope).where(
          employeeManagerAssignments,
          and(
            eq(employeeManagerAssignments.employeeId, bundle.review.employeeId),
            eq(employeeManagerAssignments.kind, 'project'),
            isNotNull(employeeManagerAssignments.projectId),
            lte(employeeManagerAssignments.effectiveFrom, bundle.cycle.periodEnd),
            or(
              isNull(employeeManagerAssignments.effectiveTo),
              gte(employeeManagerAssignments.effectiveTo, bundle.cycle.periodStart),
            ),
          ),
        ),
      );
    for (const r of mgrAssignRows) if (r.projectId) projectIdSet.add(r.projectId);

    const projectIds = [...projectIdSet];
    if (projectIds.length === 0) return [];

    const rows = await tx
      .select({
        projectId: projects.id,
        projectCode: projects.code,
        projectName: projects.name,
        pm: employees,
      })
      .from(projects)
      .innerJoin(
        employees,
        and(
          eq(employees.tenantId, projects.tenantId),
          eq(employees.organizationId, projects.organizationId),
          eq(employees.userId, projects.projectManagerUserId),
          ne(employees.status, 'exited'),
        ),
      )
      .where(scoped(scope).where(projects, inArray(projects.id, projectIds)))
      .orderBy(asc(projects.code));

    const eligible = rows.filter((r) => r.pm.id !== bundle.review.employeeId);
    if (eligible.length === 0) return [];

    const existingParts = await tx
      .select({
        authorEmployeeId: performanceReviewParts.authorEmployeeId,
        projectId: performanceReviewParts.projectId,
      })
      .from(performanceReviewParts)
      .where(
        scoped(scope).where(
          performanceReviewParts,
          and(
            eq(performanceReviewParts.reviewId, bundle.review.id),
            eq(performanceReviewParts.partKind, 'pm_feedback'),
          ),
        ),
      );
    const invitedKeys = new Set(
      existingParts.map((p) => `${p.authorEmployeeId}:${p.projectId ?? ''}`),
    );

    return eligible.map((r) => ({
      projectId: r.projectId,
      projectCode: r.projectCode,
      projectName: r.projectName,
      projectManager: employeeRef(r.pm),
      invited: invitedKeys.has(`${r.pm.id}:${r.projectId}`),
    }));
  }

  projectOptions(id: string): Promise<ReviewProjectOptionDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { bundle, viewer } = await this.reviews.requireReadable(tx, scope, principal, id, null);
        if (!(viewer.isReviewManager || viewer.manages)) return [];
        return this.options(tx, scope, bundle);
      },
      READ_ONLY,
    );
  }

  invite(id: string, body: InviteProjectManagerBody): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapPartUniqueConflict(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const { bundle, viewer } = await this.reviews.requireReadable(
          tx,
          scope,
          principal,
          id,
          'update',
        );
        if (!(viewer.isReviewManager || viewer.manages)) {
          throw partNotWritable("Only the employee's manager or HR can invite a project manager.");
        }
        if (!canInvite(bundle.review.status, bundle.cycle.status)) {
          throw reviewStatusInvalid();
        }
        const option = (await this.options(tx, scope, bundle)).find(
          (o) => o.projectId === body.projectId,
        );
        if (!option) throw notProjectManager();

        if (!option.invited) {
          const [inserted] = await tx
            .insert(performanceReviewParts)
            .values({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              reviewId: id,
              partKind: 'pm_feedback',
              authorEmployeeId: option.projectManager.id,
              projectId: body.projectId,
              answers: {},
            })
            .returning({ id: performanceReviewParts.id });

          if (option.projectManager.userId !== null) {
            await this.notify.notifyUser(tx, {
              userId: option.projectManager.userId,
              title: 'Feedback requested',
              body: 'You are asked for feedback on a performance review.',
              link: `/performance/reviews/${id}`,
              dedupeKey: `performance.pm_invited:${inserted!.id}`,
            });
          }
        }

        const reloaded = await this.reviews.loadBundle(tx, scope, id, null);
        return this.reviews.toDto(tx, scope, reloaded!, viewer);
      }),
    );
  }
}
