import {
  PerformanceTemplateSpecSchema,
  type EmployeeRefDto,
  type ListPerformanceReviewsQuery,
  type PerformanceCycleStatus,
  type PerformanceGoalDto,
  type PerformanceReviewDto,
  type PerformanceReviewListItemDto,
  type PerformanceReviewPartDto,
  type PerformanceTemplateSpec,
} from '@bos/contracts';
import {
  employees,
  performanceCycles,
  performanceGoals,
  performanceReviewParts,
  performanceReviews,
  performanceTemplateVersions,
  projects,
  scoped,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { displayNameOf } from '../../employees/employees.rules';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { PerformanceCaller } from '../performance.caller';
import { canSubmitPart, type PartGate } from './review-rules';
import {
  canReadReview,
  seesAttachments,
  seesGoals,
  seesManagerScores,
  seesRatings,
  visiblePartsFor,
  type ReviewViewer,
} from './review-visibility';
import { reviewNotFound } from './reviews.errors';
import { reviewReachWhere } from './reviews.reach';

/** Injection token for a test clock (pattern apps/api/src/modules/timesheets/cost-rates.service.ts:58-59). */
export const PERFORMANCE_REVIEWS_CLOCK = Symbol('PERFORMANCE_REVIEWS_CLOCK');

/** Document owner type of a review. Declared here, not in the policy: the policy injects this service. */
export const PERFORMANCE_REVIEW_OWNER_TYPE = 'performance_review';

export type ReviewRow = typeof performanceReviews.$inferSelect;
export type EmployeeRow = typeof employees.$inferSelect;
export interface ReviewBundle {
  review: ReviewRow;
  cycle: {
    id: string;
    name: string;
    status: PerformanceCycleStatus;
    periodStart: string;
    periodEnd: string;
    selfDue: string | null;
    managerDue: string | null;
  };
  spec: PerformanceTemplateSpec;
  employee: EmployeeRow;
  manager: EmployeeRow | null;
}

export function employeeRef(row: {
  id: string;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
  userId: string | null;
}): EmployeeRefDto {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    displayName: displayNameOf(row),
    userId: row.userId,
  };
}

@Injectable()
export class PerformanceReviewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly employeesService: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly documents: DocumentsService,
    @Optional()
    @Inject(PERFORMANCE_REVIEWS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  today(): string {
    return kathmanduDateString(this.clock());
  }

  now(): Date {
    return this.clock();
  }

  async loadBundle(
    tx: DbTransaction,
    scope: TxScope,
    reviewId: string,
    lock: 'update' | 'share' | null,
  ): Promise<ReviewBundle | null> {
    const baseQuery = tx
      .select()
      .from(performanceReviews)
      .where(scoped(scope).where(performanceReviews, eq(performanceReviews.id, reviewId)));
    const [review] = await (lock === null ? baseQuery : baseQuery.for(lock));
    if (!review) return null;

    const [cycleRow] = await tx
      .select({
        id: performanceCycles.id,
        name: performanceCycles.name,
        status: performanceCycles.status,
        periodStart: performanceCycles.periodStart,
        periodEnd: performanceCycles.periodEnd,
        selfDue: performanceCycles.selfDue,
        managerDue: performanceCycles.managerDue,
        spec: performanceTemplateVersions.spec,
      })
      .from(performanceCycles)
      .innerJoin(
        performanceTemplateVersions,
        and(
          eq(performanceTemplateVersions.tenantId, performanceCycles.tenantId),
          eq(performanceTemplateVersions.organizationId, performanceCycles.organizationId),
          eq(performanceTemplateVersions.id, performanceCycles.templateVersionId),
        ),
      )
      .where(scoped(scope).where(performanceCycles, eq(performanceCycles.id, review.cycleId)));
    if (!cycleRow) throw new Error(`Missing cycle ${review.cycleId} for review ${review.id}`);

    const spec = PerformanceTemplateSpecSchema.parse(cycleRow.spec);

    const [employee] = await tx
      .select()
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, review.employeeId)));
    if (!employee) throw new Error(`Missing employee ${review.employeeId} for review ${review.id}`);

    let manager: EmployeeRow | null = null;
    if (review.managerEmployeeId !== null) {
      const [mgr] = await tx
        .select()
        .from(employees)
        .where(scoped(scope).where(employees, eq(employees.id, review.managerEmployeeId)));
      manager = mgr ?? null;
    }

    return {
      review,
      cycle: {
        id: cycleRow.id,
        name: cycleRow.name,
        status: cycleRow.status,
        periodStart: cycleRow.periodStart,
        periodEnd: cycleRow.periodEnd,
        selfDue: cycleRow.selfDue,
        managerDue: cycleRow.managerDue,
      },
      spec,
      employee,
      manager,
    };
  }

  async viewerFor(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    bundle: ReviewBundle,
  ): Promise<ReviewViewer> {
    const me =
      (await this.employeesService.employeeForUser(tx, scope, principal.userId))?.id ?? null;
    const current =
      me === null
        ? null
        : await this.reporting.functionalManagerOf(tx, scope, bundle.review.employeeId, this.today());
    let isProjectManager = false;
    if (me !== null) {
      const [pmRow] = await tx
        .select({ id: performanceReviewParts.id })
        .from(performanceReviewParts)
        .where(
          scoped(scope).where(
            performanceReviewParts,
            and(
              eq(performanceReviewParts.reviewId, bundle.review.id),
              eq(performanceReviewParts.partKind, 'pm_feedback'),
              eq(performanceReviewParts.authorEmployeeId, me),
            ),
          ),
        )
        .limit(1);
      isProjectManager = pmRow !== undefined;
    }

    return {
      employeeId: me,
      isEmployee: me !== null && me === bundle.review.employeeId,
      isReviewManager: me !== null && me === bundle.review.managerEmployeeId,
      isCurrentManager: me !== null && current === me,
      isProjectManager,
      readsAll: principal.grants.get('performance.read') === 'all',
      manages: principal.grants.has('performance.manage'),
    };
  }

  async requireReadable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    reviewId: string,
    lock: 'update' | 'share' | null,
  ): Promise<{ bundle: ReviewBundle; viewer: ReviewViewer }> {
    const bundle = await this.loadBundle(tx, scope, reviewId, lock);
    if (!bundle) throw reviewNotFound();
    const viewer = await this.viewerFor(tx, scope, principal, bundle);
    if (!canReadReview(viewer)) throw reviewNotFound();
    return { bundle, viewer };
  }

  async toDto(
    tx: DbTransaction,
    scope: TxScope,
    bundle: ReviewBundle,
    viewer: ReviewViewer,
  ): Promise<PerformanceReviewDto> {
    const { review, cycle, spec, employee, manager } = bundle;
    const partRows = await tx
      .select({
        part: performanceReviewParts,
        projectName: projects.name,
        author: employees,
      })
      .from(performanceReviewParts)
      .innerJoin(
        employees,
        and(
          eq(employees.tenantId, performanceReviewParts.tenantId),
          eq(employees.organizationId, performanceReviewParts.organizationId),
          eq(employees.id, performanceReviewParts.authorEmployeeId),
        ),
      )
      .leftJoin(
        projects,
        and(
          eq(projects.tenantId, performanceReviewParts.tenantId),
          eq(projects.organizationId, performanceReviewParts.organizationId),
          eq(projects.id, performanceReviewParts.projectId),
        ),
      )
      .where(
        scoped(scope).where(
          performanceReviewParts,
          eq(performanceReviewParts.reviewId, review.id),
        ),
      )
      .orderBy(asc(performanceReviewParts.createdAt), asc(performanceReviewParts.id));

    const visible = visiblePartsFor(
      viewer,
      review.status,
      partRows.map((r) => ({
        partKind: r.part.partKind,
        status: r.part.status,
        authorEmployeeId: r.part.authorEmployeeId,
        row: r,
      })),
    );

    const parts: PerformanceReviewPartDto[] = visible.map(({ row: r }) => ({
      id: r.part.id,
      partKind: r.part.partKind,
      author: employeeRef(r.author),
      projectId: r.part.projectId,
      projectName: r.projectName ?? null,
      answers: r.part.answers ?? null,
      status: r.part.status,
      submittedAt: r.part.submittedAt?.toISOString() ?? null,
      version: r.part.version,
    }));

    const goals = seesGoals(viewer) ? await this.goalDtos(tx, scope, bundle, viewer) : [];
    const attachmentDocumentIds = seesAttachments(viewer)
      ? [
          ...new Set(
            (
              await this.documents.listForOwner(
                scope,
                PERFORMANCE_REVIEW_OWNER_TYPE,
                review.id,
                tx,
              )
            ).map((d) => d.documentId),
          ),
        ]
      : [];

    const pmOnly =
      viewer.isProjectManager &&
      !viewer.readsAll &&
      !viewer.isEmployee &&
      !viewer.isReviewManager &&
      !viewer.isCurrentManager;

    return {
      id: review.id,
      cycleId: review.cycleId,
      cycleName: cycle.name,
      cycleStatus: cycle.status,
      employee: employeeRef(employee),
      manager: manager ? employeeRef(manager) : null,
      status: review.status,
      spec,
      parts,
      goals,
      attachmentDocumentIds,
      releasedAt: review.releasedAt?.toISOString() ?? null,
      acknowledgedAt: review.acknowledgedAt?.toISOString() ?? null,
      acknowledgementComment: pmOnly ? null : review.acknowledgementComment,
      employeeDisagrees: pmOnly ? false : review.employeeDisagrees,
      finalisedAt: review.finalisedAt?.toISOString() ?? null,
      contentSha256: review.contentSha256,
      version: review.version,
      ...(seesRatings(viewer, review.status)
        ? { managerRating: review.managerRating, finalRating: review.finalRating }
        : {}),
      ...(viewer.manages ? { moderationNote: review.moderationNote } : {}),
    };
  }

  async goalDtos(
    tx: DbTransaction,
    scope: TxScope,
    bundle: ReviewBundle,
    viewer: ReviewViewer,
  ): Promise<PerformanceGoalDto[]> {
    const showManagerScore = seesManagerScores(viewer, bundle.review.status);
    const rows = await tx
      .select()
      .from(performanceGoals)
      .where(
        scoped(scope).where(
          performanceGoals,
          eq(performanceGoals.reviewId, bundle.review.id),
        ),
      )
      .orderBy(asc(performanceGoals.sortOrder), asc(performanceGoals.id));

    return rows.map((row) => ({
      id: row.id,
      reviewId: row.reviewId,
      title: row.title,
      measure: row.measure,
      target: row.target,
      weight: row.weight,
      status: row.status,
      selfScore: row.selfScore,
      ...(showManagerScore ? { managerScore: row.managerScore } : {}),
      sortOrder: row.sortOrder,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async list(
    query: ListPerformanceReviewsQuery,
  ): Promise<{ items: PerformanceReviewListItemDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const readScope = principal.grants.get('performance.read');
    if (query.view === 'all' && readScope !== 'all') {
      throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
    }

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const me =
          (await this.employeesService.employeeForUser(tx, scope, principal.userId))?.id ?? null;
        const reports =
          me === null ? [] : await this.reporting.directReportsOf(tx, scope, me, this.today());

        let reach: SQL | undefined;
        switch (query.view) {
          case 'mine':
            reach = reviewReachWhere(me, reports, ['mine']);
            break;
          case 'team':
            reach = reviewReachWhere(me, reports, ['team']);
            break;
          case 'feedback':
            reach = reviewReachWhere(me, reports, ['feedback']);
            break;
          case 'all':
            reach = undefined;
            break;
          case undefined:
            reach =
              readScope === 'all'
                ? undefined
                : reviewReachWhere(me, reports, ['mine', 'team', 'feedback']);
            break;
        }

        const filters: SQL[] = [];
        if (reach !== undefined) filters.push(reach);
        if (query.cycleId !== undefined) {
          filters.push(eq(performanceReviews.cycleId, query.cycleId));
        }
        if (query.employeeId !== undefined) {
          filters.push(eq(performanceReviews.employeeId, query.employeeId));
        }
        if (query.status !== undefined && query.status.length > 0) {
          filters.push(inArray(performanceReviews.status, [...query.status]));
        }

        const where = scoped(scope).where(
          performanceReviews,
          filters.length > 0 ? and(...filters) : undefined,
        );

        const [countRow] = await tx
          .select({ total: count() })
          .from(performanceReviews)
          .where(where);
        const total = Number(countRow?.total ?? 0);

        const managerEmployees = alias(employees, 'manager_employees');
        const rows = await tx
          .select({
            review: performanceReviews,
            cycleName: performanceCycles.name,
            cycleStatus: performanceCycles.status,
            periodStart: performanceCycles.periodStart,
            selfDue: performanceCycles.selfDue,
            managerDue: performanceCycles.managerDue,
            employee: employees,
            manager: managerEmployees,
          })
          .from(performanceReviews)
          .innerJoin(
            performanceCycles,
            and(
              eq(performanceCycles.tenantId, performanceReviews.tenantId),
              eq(performanceCycles.organizationId, performanceReviews.organizationId),
              eq(performanceCycles.id, performanceReviews.cycleId),
            ),
          )
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, performanceReviews.tenantId),
              eq(employees.organizationId, performanceReviews.organizationId),
              eq(employees.id, performanceReviews.employeeId),
            ),
          )
          .leftJoin(
            managerEmployees,
            and(
              eq(managerEmployees.tenantId, performanceReviews.tenantId),
              eq(managerEmployees.organizationId, performanceReviews.organizationId),
              eq(managerEmployees.id, performanceReviews.managerEmployeeId),
            ),
          )
          .where(where)
          .orderBy(
            desc(performanceCycles.periodStart),
            asc(employees.employeeNo),
            asc(performanceReviews.id),
          )
          .limit(query.limit)
          .offset(query.offset);

        const reviewIds = rows.map((r) => r.review.id);
        const myDrafts = new Set<string>();
        if (me !== null && reviewIds.length > 0) {
          const draftRows = await tx
            .select({ reviewId: performanceReviewParts.reviewId })
            .from(performanceReviewParts)
            .where(
              scoped(scope).where(
                performanceReviewParts,
                and(
                  eq(performanceReviewParts.partKind, 'pm_feedback'),
                  eq(performanceReviewParts.status, 'draft'),
                  eq(performanceReviewParts.authorEmployeeId, me),
                  inArray(performanceReviewParts.reviewId, reviewIds),
                ),
              ),
            );
          for (const d of draftRows) myDrafts.add(d.reviewId);
        }

        const today = this.today();
        const items: PerformanceReviewListItemDto[] = rows.map((r) => {
          const gate = (
            kind: PartGate['kind'],
            partStatus: PartGate['partStatus'],
          ): PartGate => ({
            kind,
            reviewStatus: r.review.status,
            cycleStatus: r.cycleStatus,
            partStatus,
            today,
            selfDue: r.selfDue,
          });

          let myTurn = false;
          let dueOn: string | null = null;
          if (me !== null && r.review.employeeId === me && canSubmitPart(gate('self', 'draft'))) {
            myTurn = true;
            dueOn = r.selfDue;
          } else if (
            me !== null &&
            r.review.managerEmployeeId === me &&
            canSubmitPart(gate('manager', 'draft'))
          ) {
            myTurn = true;
            dueOn = r.managerDue;
          } else if (myDrafts.has(r.review.id) && canSubmitPart(gate('pm_feedback', 'draft'))) {
            myTurn = true;
            dueOn = r.managerDue;
          } else {
            myTurn = false;
            dueOn =
              r.review.status === 'not_started'
                ? r.selfDue
                : r.review.status === 'self_submitted'
                  ? r.managerDue
                  : null;
          }

          return {
            id: r.review.id,
            cycleId: r.review.cycleId,
            cycleName: r.cycleName,
            employee: employeeRef(r.employee),
            manager: r.manager ? employeeRef(r.manager) : null,
            status: r.review.status,
            dueOn,
            myTurn,
          };
        });

        return { items, total };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<PerformanceReviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { bundle, viewer } = await this.requireReadable(tx, scope, principal, id, null);
        return this.toDto(tx, scope, bundle, viewer);
      },
      READ_ONLY,
    );
  }
}
