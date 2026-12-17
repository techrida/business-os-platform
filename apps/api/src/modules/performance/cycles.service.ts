// Review cycles (P7 unit H24, sections 8d and 8e): a draft cycle is edited and its participants chosen; opening it
// creates one review per participant with the functional manager of the Kathmandu day kept on it, and tells each
// participant; advancing moves through manager review, moderation and release; closing waits for every review to
// be final. The cycle state table is CYCLE_NEXT_PHASE plus the draft, close and discard moves here.
import {
  PERFORMANCE_REVIEW_STATUSES,
  type CreatePerformanceCycleBody,
  type EmployeeRefDto,
  type PeopleVersionBodySchema,
  type PerformanceCycleDetailDto,
  type PerformanceCycleDto,
  type PerformanceReviewListItemDto,
  type PerformanceReviewStatus,
  type PutCycleParticipantsBody,
  type UpdatePerformanceCycleBody,
} from '@bos/contracts';
import {
  employees,
  performanceCycleParticipants,
  performanceCycles,
  performanceReviews,
  performanceTemplates,
  performanceTemplateVersions,
  scoped,
  users,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNotNull, ne, notInArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { displayNameOf } from '../employees/employees.rules';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { PERFORMANCE_CLOCK, systemClock, type PerformanceClock } from './performance.clock';
import { PerformanceCaller } from './performance.caller';
import { CYCLE_NEXT_PHASE, checkCycleDates, reviewDueOn } from './performance.rules';
import { PerformanceReleaseService } from './moderation/review-release.service';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
type CycleRow = typeof performanceCycles.$inferSelect;
type CycleStatus = CycleRow['status'];

interface CycleDates {
  periodStart: string;
  periodEnd: string;
  selfDue: string | null;
  managerDue: string | null;
  releaseOn: string | null;
}

const statusInvalid = () =>
  new ConflictException({
    code: 'cycle_status_invalid',
    message: 'This cycle cannot do that in its current phase.',
  });

function requireStatus(row: CycleRow, ...allowed: CycleStatus[]): void {
  if (!allowed.includes(row.status)) throw statusInvalid();
}

function dates(c: CycleDates): void {
  const problems = checkCycleDates(c);
  if (problems.length > 0) {
    throw new BadRequestException({ code: 'bad_request', message: problems.join(' ') });
  }
}

const employeeRef = (e: {
  id: string;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
  userId: string | null;
}): EmployeeRefDto => ({
  id: e.id,
  employeeNo: e.employeeNo,
  displayName: displayNameOf(e),
  userId: e.userId,
});

@Injectable()
export class PerformanceCyclesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    // Unused here; H25 and H26 read employee refs through it.
    readonly employees: EmployeesService,
    private readonly line: ReportingLineService,
    private readonly notify: NotifyService,
    @Optional()
    @Inject(PERFORMANCE_CLOCK)
    private readonly clock: PerformanceClock = systemClock,
    @Optional()
    @Inject(PerformanceReleaseService)
    private readonly release: PerformanceReleaseService | undefined = undefined,
  ) {}

  list(): Promise<PerformanceCycleDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const c = performanceCycles;
        const rows = await tx
          .select()
          .from(c)
          .where(scoped(scope).where(c))
          .orderBy(desc(c.periodStart), asc(c.name), asc(c.id));
        const out: PerformanceCycleDto[] = [];
        for (const row of rows) out.push(await this.toDto(tx, scope, row));
        return out;
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<PerformanceCycleDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => this.detail(tx, scope, await this.loadCycle(tx, scope, id, false)),
      READ_ONLY,
    );
  }

  create(body: CreatePerformanceCycleBody): Promise<PerformanceCycleDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.requirePublished(tx, scope, body.templateVersionId);
      const values = {
        name: body.name,
        periodStart: body.periodStart,
        periodEnd: body.periodEnd,
        templateVersionId: body.templateVersionId,
        selfDue: body.selfDue ?? null,
        managerDue: body.managerDue ?? null,
        releaseOn: body.releaseOn ?? null,
      };
      dates(values);
      const [row] = await tx
        .insert(performanceCycles)
        .values(
          scoped(scope).values({
            ...values,
            status: 'draft' as const,
            createdBy: principal.userId,
          }),
        )
        .returning();
      return this.toDto(tx, scope, row!);
    });
  }

  update(id: string, body: UpdatePerformanceCycleBody): Promise<PerformanceCycleDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      requireStatus(row, 'draft');
      const present = Object.fromEntries(
        Object.entries(body.cycle).filter(([, value]) => value !== undefined),
      ) as Partial<CreatePerformanceCycleBody>;
      if (present.templateVersionId !== undefined) {
        await this.requirePublished(tx, scope, present.templateVersionId);
      }
      dates({
        periodStart: present.periodStart ?? row.periodStart,
        periodEnd: present.periodEnd ?? row.periodEnd,
        selfDue: 'selfDue' in present ? (present.selfDue ?? null) : row.selfDue,
        managerDue: 'managerDue' in present ? (present.managerDue ?? null) : row.managerDue,
        releaseOn: 'releaseOn' in present ? (present.releaseOn ?? null) : row.releaseOn,
      });
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        ...present,
        updatedAt: new Date(),
      });
      return this.toDto(tx, scope, updated);
    });
  }

  putParticipants(id: string, body: PutCycleParticipantsBody): Promise<PerformanceCycleDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      requireStatus(row, 'draft');
      const ids = [...new Set(body.employeeIds)];
      if (ids.length > 0) {
        const e = employees;
        const [found] = await tx
          .select({ n: count() })
          .from(e)
          .where(scoped(scope).where(e, and(inArray(e.id, ids), ne(e.status, 'exited'))));
        if ((found?.n ?? 0) !== ids.length) {
          throw new BadRequestException({
            code: 'bad_request',
            message: 'Some people cannot be added: they have left or are not in this company.',
          });
        }
      }
      const p = performanceCycleParticipants;
      await tx
        .delete(p)
        .where(
          scoped(scope).where(
            p,
            ids.length > 0
              ? and(eq(p.cycleId, id), notInArray(p.employeeId, ids))
              : eq(p.cycleId, id),
          ),
        );
      if (ids.length > 0) {
        await tx
          .insert(p)
          .values(
            ids.map((employeeId) =>
              scoped(scope).values({ cycleId: id, employeeId, addedBy: principal.userId }),
            ),
          )
          .onConflictDoNothing();
      }
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        updatedAt: new Date(),
      });
      return this.detail(tx, scope, updated);
    });
  }

  open(id: string, body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      requireStatus(row, 'draft');
      await this.requirePublished(tx, scope, row.templateVersionId);
      const p = performanceCycleParticipants;
      // A participant who left after being added still gets a review: HR removes them before opening.
      const people = await tx
        .select({ employeeId: p.employeeId, userId: employees.userId })
        .from(p)
        .innerJoin(
          employees,
          and(eq(employees.tenantId, p.tenantId), eq(employees.id, p.employeeId)),
        )
        .where(scoped(scope).where(p, eq(p.cycleId, id)))
        .orderBy(asc(employees.employeeNo));
      if (people.length === 0) {
        throw new ConflictException({
          code: 'cycle_no_participants',
          message: 'Add at least one participant before opening the cycle.',
        });
      }
      const now = this.clock();
      const day = kathmanduDateString(now);
      const reviews = [];
      for (const person of people) {
        const managerEmployeeId = await this.line.functionalManagerOf(
          tx,
          scope,
          person.employeeId,
          day,
        );
        reviews.push(
          scoped(scope).values({
            cycleId: id,
            employeeId: person.employeeId,
            managerEmployeeId,
            status: 'not_started' as const,
          }),
        );
      }
      await tx.insert(performanceReviews).values(reviews);
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        status: 'self_review',
        openedAt: now,
        updatedAt: now,
      });
      const actorName = await this.actorName(tx, scope, principal.userId);
      for (const person of people) {
        if (person.userId === null) continue;
        await this.notify.notifyUser(tx, {
          userId: person.userId,
          title: `Review cycle open: ${row.name}`,
          body: row.selfDue
            ? `Write your self-review by ${row.selfDue}.`
            : 'Write your self-review.',
          link: '/performance/',
          email: {
            template: 'people.review.phase_opened',
            vars: { actorName, linkPath: '/performance/' },
          },
          dedupeKey: `people.review.phase_opened:${id}:self_review:${person.userId}`,
        });
      }
      return this.toDto(tx, scope, updated);
    });
  }

  advance(id: string, body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      const next = CYCLE_NEXT_PHASE[row.status];
      if (next === undefined) throw statusInvalid();
      const now = this.clock();
      const r = performanceReviews;
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        status: next,
        updatedAt: now,
      });
      if (row.status === 'moderation') {
        if (!this.release) throw new Error('PerformanceReleaseService is not available');
        const actorName = await this.release.actorNameFor(tx, scope, principal.userId);
        await this.release.releaseModeratedOfCycle(tx, scope, row.id, actorName, now);
      }
      if (next === 'manager_review') {
        const managers = await tx
          .selectDistinct({ userId: employees.userId })
          .from(r)
          .innerJoin(
            employees,
            and(eq(employees.tenantId, r.tenantId), eq(employees.id, r.managerEmployeeId)),
          )
          .where(scoped(scope).where(r, and(eq(r.cycleId, id), isNotNull(r.managerEmployeeId))));
        const actorName = await this.actorName(tx, scope, principal.userId);
        for (const manager of managers) {
          if (manager.userId === null) continue;
          await this.notify.notifyUser(tx, {
            userId: manager.userId,
            title: `Manager reviews open: ${row.name}`,
            body: row.managerDue
              ? `Write the manager evaluations for your team by ${row.managerDue}.`
              : 'Write the manager evaluations for your team.',
            link: '/performance/team',
            email: {
              template: 'people.review.phase_opened',
              vars: { actorName, linkPath: '/performance/team' },
            },
            dedupeKey: `people.review.phase_opened:${id}:manager_review:${manager.userId}`,
          });
        }
      }
      return this.toDto(tx, scope, updated);
    });
  }

  close(id: string, body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      requireStatus(row, 'released');
      const r = performanceReviews;
      const [open] = await tx
        .select({ id: r.id })
        .from(r)
        .where(scoped(scope).where(r, and(eq(r.cycleId, id), ne(r.status, 'finalised'))))
        .limit(1);
      if (open !== undefined) {
        throw new ConflictException({
          code: 'reviews_not_finalised',
          message: 'Every review must be final before the cycle closes.',
        });
      }
      const now = this.clock();
      // closed_at starts the performance_reviews retention clock (names/people/tables.md 22c).
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        status: 'closed',
        closedAt: now,
        updatedAt: now,
      });
      return this.toDto(tx, scope, updated);
    });
  }

  discard(id: string, body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.loadCycle(tx, scope, id, true);
      requireStatus(row, 'draft');
      // Participants stay: the audit trail shows who was chosen.
      const updated = await updateVersioned(tx, performanceCycles, id, body.expectedVersion, {
        status: 'discarded',
        updatedAt: new Date(),
      });
      return this.toDto(tx, scope, updated);
    });
  }

  private async toDto(
    tx: DbTransaction,
    scope: TxScope,
    row: CycleRow,
  ): Promise<PerformanceCycleDto> {
    const v = performanceTemplateVersions;
    const t = performanceTemplates;
    const [template] = await tx
      .select({ name: t.name })
      .from(v)
      .innerJoin(t, and(eq(t.tenantId, v.tenantId), eq(t.id, v.templateId)))
      .where(scoped(scope).where(v, eq(v.id, row.templateVersionId)));
    const p = performanceCycleParticipants;
    const [participants] = await tx
      .select({ n: count() })
      .from(p)
      .where(scoped(scope).where(p, eq(p.cycleId, row.id)));
    const r = performanceReviews;
    const counts = await tx
      .select({ status: r.status, n: count() })
      .from(r)
      .where(scoped(scope).where(r, eq(r.cycleId, row.id)))
      .groupBy(r.status);
    const progress = Object.fromEntries(PERFORMANCE_REVIEW_STATUSES.map((s) => [s, 0])) as Record<
      PerformanceReviewStatus,
      number
    >;
    for (const c of counts) progress[c.status] = c.n;
    return {
      id: row.id,
      name: row.name,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      templateVersionId: row.templateVersionId,
      status: row.status,
      selfDue: row.selfDue,
      managerDue: row.managerDue,
      releaseOn: row.releaseOn,
      openedAt: row.openedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      createdBy: row.createdBy,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      templateName: template?.name ?? '',
      participants: participants?.n ?? 0,
      progress,
    };
  }

  /** The cycle's DTO with its participants and reviews, read in the caller's transaction. */
  private async detail(
    tx: DbTransaction,
    scope: TxScope,
    row: CycleRow,
  ): Promise<PerformanceCycleDetailDto> {
    const e = employees;
    const person = {
      id: e.id,
      employeeNo: e.employeeNo,
      legalName: e.legalName,
      preferredName: e.preferredName,
      userId: e.userId,
    };
    const p = performanceCycleParticipants;
    const participantRows = await tx
      .select(person)
      .from(p)
      .innerJoin(e, and(eq(e.tenantId, p.tenantId), eq(e.id, p.employeeId)))
      .where(scoped(scope).where(p, eq(p.cycleId, row.id)))
      .orderBy(asc(e.employeeNo));
    const r = performanceReviews;
    const manager = alias(employees, 'manager');
    const reviewRows = await tx
      .select({
        id: r.id,
        status: r.status,
        employee: person,
        manager: {
          id: manager.id,
          employeeNo: manager.employeeNo,
          legalName: manager.legalName,
          preferredName: manager.preferredName,
          userId: manager.userId,
        },
      })
      .from(r)
      .innerJoin(e, and(eq(e.tenantId, r.tenantId), eq(e.id, r.employeeId)))
      .leftJoin(manager, and(eq(manager.tenantId, r.tenantId), eq(manager.id, r.managerEmployeeId)))
      .where(scoped(scope).where(r, eq(r.cycleId, row.id)))
      .orderBy(asc(e.employeeNo));
    const reviews: PerformanceReviewListItemDto[] = reviewRows.map((review) => ({
      id: review.id,
      cycleId: row.id,
      cycleName: row.name,
      employee: employeeRef(review.employee),
      manager: review.manager === null ? null : employeeRef(review.manager),
      status: review.status,
      dueOn: reviewDueOn(review.status, row),
      // HR's view; H25 computes it for its own lists.
      myTurn: false,
    }));
    return {
      ...(await this.toDto(tx, scope, row)),
      participantList: participantRows.map(employeeRef),
      reviews,
    };
  }

  private async loadCycle(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<CycleRow> {
    const c = performanceCycles;
    const query = tx
      .select()
      .from(c)
      .where(scoped(scope).where(c, eq(c.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Cycle not found' });
    }
    return row;
  }

  private async requirePublished(
    tx: DbTransaction,
    scope: TxScope,
    versionId: string,
  ): Promise<void> {
    const v = performanceTemplateVersions;
    const [version] = await tx
      .select({ status: v.status })
      .from(v)
      .where(scoped(scope).where(v, eq(v.id, versionId)));
    if (version === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Template version not found' });
    }
    if (version.status !== 'published') {
      throw new ConflictException({
        code: 'template_version_not_published',
        message: 'Choose a published template version.',
      });
    }
  }

  private async actorName(tx: DbTransaction, scope: TxScope, userId: string): Promise<string> {
    const [user] = await tx
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, userId)));
    return user?.displayName ?? user?.email ?? 'HR';
  }
}
