import {
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  type CreateFiscalYearBody,
  type FiscalPeriodDto,
  type FiscalYearDto,
  type HardClosePeriodBody,
  type PeriodPolicyDto,
  type ReopenPeriodBody,
  type SetPeriodPolicyBody,
  type VersionBody,
  WorkflowSpecSchema,
} from '@bos/contracts';
import {
  approvalRequests,
  fiscalPeriods,
  fiscalYears,
  glBooks,
  journals,
  postingEvents,
  scoped,
  workflowDefinitions,
  workflowVersions,
} from '@bos/db';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, lt, ne, notExists, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { otherEligibleUsers } from '../../../platform/authz/sole-eligible';
import { soleFounderOf, withoutSoleFounder } from '../../../platform/sod/sole-founder';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { EventsService } from '../../../platform/events/events.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodsCaller } from './gl-periods.caller';
import { dayAfter, dayBefore, fiscalPeriodDto, fiscalYearDto } from './gl-periods.rules';

export const GL_PERIOD_ERROR_CODES = {
  fiscal_year_exists: HttpStatus.CONFLICT,
  books_not_live: HttpStatus.CONFLICT,
  period_has_blockers: HttpStatus.CONFLICT,
  period_earlier_open: HttpStatus.CONFLICT,
  reopen_already_requested: HttpStatus.CONFLICT,
  close_check_missing: HttpStatus.CONFLICT,
  fiscal_year_not_adjacent: HttpStatus.UNPROCESSABLE_ENTITY,
  sole_eligible_reason_required: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlPeriodErrorCode = keyof typeof GL_PERIOD_ERROR_CODES;

export class GlPeriodError extends HttpException {
  constructor(code: GlPeriodErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_PERIOD_ERROR_CODES[code],
    );
  }
}

class NoEligibleApprover extends Error {}

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Period not found' });
const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
const invalidTransition = (status: string, verb: string) =>
  new ConflictException({
    code: 'invalid_transition',
    message: `A ${status} period cannot be ${verb}`,
  });

type PeriodRow = typeof fiscalPeriods.$inferSelect;

@Injectable()
export class GlPeriodsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlPeriodsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly events: EventsService,
    private readonly checks: CloseCheckRegistry,
    @Optional() private readonly roleCache?: RoleCache,
  ) {}

  async listYears(): Promise<FiscalYearDto[]> {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    const { years, periods, notPosted, counting } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const years = await tx
          .select()
          .from(fiscalYears)
          .where(scoped(scope).where(fiscalYears))
          .orderBy(desc(fiscalYears.startDate));
        const periods = await tx
          .select()
          .from(fiscalPeriods)
          .where(scoped(scope).where(fiscalPeriods))
          .orderBy(asc(fiscalPeriods.startDate));
        const [books] = await tx
          .select({ state: glBooks.state, generation: glBooks.currentGeneration })
          .from(glBooks)
          .where(scoped(scope).where(glBooks));
        const counting = books !== undefined && books.state !== 'setup';
        const notPosted = new Map<string, number>();
        if (counting) {
          const rows = await tx
            .select({ periodId: fiscalPeriods.id, count: count(postingEvents.id) })
            .from(fiscalPeriods)
            .innerJoin(
              postingEvents,
              and(
                eq(postingEvents.tenantId, fiscalPeriods.tenantId),
                eq(postingEvents.organizationId, fiscalPeriods.organizationId),
                sql`${postingEvents.accountingDate} BETWEEN ${fiscalPeriods.startDate} AND ${fiscalPeriods.endDate}`,
              ),
            )
            .where(
              and(
                scoped(scope).where(fiscalPeriods),
                notExists(
                  tx
                    .select({ id: journals.id })
                    .from(journals)
                    .where(
                      and(
                        eq(journals.tenantId, postingEvents.tenantId),
                        eq(journals.organizationId, postingEvents.organizationId),
                        eq(journals.postingEventId, postingEvents.id),
                        eq(journals.generation, books.generation),
                      ),
                    ),
                ),
              ),
            )
            .groupBy(fiscalPeriods.id);
          for (const row of rows) notPosted.set(row.periodId, row.count);
        }
        return { years, periods, notPosted, counting };
      },
      READ_ONLY,
    );
    const byYear = new Map<string, FiscalPeriodDto[]>();
    for (const period of periods) {
      const list = byYear.get(period.fiscalYearId) ?? [];
      list.push(fiscalPeriodDto(period, counting ? (notPosted.get(period.id) ?? 0) : null));
      byYear.set(period.fiscalYearId, list);
    }
    return years.map((year) => fiscalYearDto(year, byYear.get(year.id) ?? []));
  }

  createYear(body: CreateFiscalYearBody, key: string): Promise<FiscalYearDto> {
    return this.command('gl_fiscal_year.create', key, null, body, 201, async (tx, scope, actor) => {
      let range: ReturnType<typeof bsYearRange>;
      try {
        range = bsYearRange(body.fiscalYear);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new BadRequestException({
          code: 'bad_request',
          message: `Fiscal year ${body.fiscalYear} is outside the supported calendar`,
        });
      }
      const years = await tx.select().from(fiscalYears).where(scoped(scope).where(fiscalYears));
      if (years.some((year) => year.label === body.fiscalYear)) {
        throw new GlPeriodError(
          'fiscal_year_exists',
          `Fiscal year ${body.fiscalYear} already exists`,
        );
      }
      if (years.length > 0) {
        const latestEnd = years.reduce(
          (max, year) => (year.endDate > max ? year.endDate : max),
          years[0]!.endDate,
        );
        const earliestStart = years.reduce(
          (min, year) => (year.startDate < min ? year.startDate : min),
          years[0]!.startDate,
        );
        if (range.start !== dayAfter(latestEnd) && range.end !== dayBefore(earliestStart)) {
          throw new GlPeriodError(
            'fiscal_year_not_adjacent',
            `Fiscal year ${body.fiscalYear} must follow or precede the years that exist`,
          );
        }
      }
      let year: typeof fiscalYears.$inferSelect | undefined;
      let rows: PeriodRow[];
      try {
        [year] = await tx
          .insert(fiscalYears)
          .values({
            ...scope,
            label: body.fiscalYear,
            startDate: range.start,
            endDate: range.end,
            createdBy: actor.id,
          })
          .returning();
        if (year === undefined) throw new Error('fiscal year insert returned no row');
        const createdYear = year;
        const months = bsPeriodsOf(body.fiscalYear);
        rows = await tx
          .insert(fiscalPeriods)
          .values(
            months.map((period) => ({
              ...scope,
              fiscalYearId: createdYear.id,
              periodNo: period.periodNo,
              bsYear: period.bsYear,
              bsMonth: period.bsMonth,
              name: period.name,
              startDate: period.start,
              endDate: period.end,
            })),
          )
          .returning();
      } catch (error) {
        const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
        if (pg?.code === '23505' && pg.constraint === 'fiscal_years_tenant_org_label_unique') {
          throw new GlPeriodError(
            'fiscal_year_exists',
            `Fiscal year ${body.fiscalYear} already exists`,
          );
        }
        if (
          pg?.code === '23P01' &&
          (pg.constraint === 'fiscal_years_no_overlap' ||
            pg.constraint === 'fiscal_periods_no_overlap')
        ) {
          throw new GlPeriodError(
            'fiscal_year_not_adjacent',
            `Fiscal year ${body.fiscalYear} must follow or precede the years that exist`,
          );
        }
        throw error;
      }
      const [books] = await tx
        .select({ state: glBooks.state })
        .from(glBooks)
        .where(scoped(scope).where(glBooks));
      const initialNotPosted = books !== undefined && books.state !== 'setup' ? 0 : null;
      await this.audit.record(tx, {
        action: 'gl.fiscal_year.created',
        entityType: 'fiscal_years',
        entityId: year.id,
        after: { label: year.label, startDate: year.startDate, endDate: year.endDate },
      });
      const ordered = [...rows].sort((a, b) => a.periodNo - b.periodNo);
      return fiscalYearDto(
        year,
        ordered.map((row) => fiscalPeriodDto(row, initialNotPosted)),
      );
    });
  }

  softClose(id: string, body: VersionBody, key: string): Promise<FiscalPeriodDto> {
    return this.command('gl_period.soft_close', key, id, body, 200, async (tx, scope, actor) => {
      const period = await this.lockPeriod(tx, scope, id);
      this.assertVersion(period, body.expectedVersion);
      if (period.status !== 'open') throw invalidTransition(period.status, 'soft closed');
      const [books] = await tx
        .select({ state: glBooks.state })
        .from(glBooks)
        .where(scoped(scope).where(glBooks));
      if (books?.state !== 'live')
        throw new GlPeriodError('books_not_live', 'Periods can be closed once the books are live');
      const now = new Date();
      const [updated] = await tx
        .update(fiscalPeriods)
        .set({
          status: 'soft_closed',
          softClosedAt: now,
          softClosedBy: actor.id,
          version: sql`${fiscalPeriods.version} + 1`,
          updatedAt: now,
        })
        .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
        .returning();
      if (!updated) throw notFound();
      await this.audit.record(tx, {
        action: 'gl.period.soft_closed',
        entityType: 'fiscal_periods',
        entityId: id,
        before: { status: period.status },
        after: { status: updated.status },
      });
      return fiscalPeriodDto(updated, null);
    });
  }

  reopen(id: string, body: ReopenPeriodBody, key: string): Promise<FiscalPeriodDto> {
    return this.command('gl_period.reopen', key, id, body, 200, async (tx, scope) => {
      const period = await this.lockPeriod(tx, scope, id);
      this.assertVersion(period, body.expectedVersion);
      if (period.status !== 'soft_closed')
        throw invalidTransition(
          period.status,
          'reopened; ask for a reopen of a hard-closed period',
        );
      const now = new Date();
      const [updated] = await tx
        .update(fiscalPeriods)
        .set({
          status: 'open',
          softClosedAt: null,
          softClosedBy: null,
          lastReopenReason: body.reason,
          version: sql`${fiscalPeriods.version} + 1`,
          updatedAt: now,
        })
        .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
        .returning();
      if (!updated) throw notFound();
      await this.audit.record(tx, {
        action: 'gl.period.reopened',
        entityType: 'fiscal_periods',
        entityId: id,
        meta: { reason: body.reason },
      });
      return fiscalPeriodDto(updated, null);
    });
  }

  hardClose(id: string, body: HardClosePeriodBody, key: string): Promise<FiscalPeriodDto> {
    return this.command('gl_period.hard_close', key, id, body, 200, async (tx, scope, actor) => {
      const period = await this.lockPeriod(tx, scope, id);
      this.assertVersion(period, body.expectedVersion);
      if (period.status !== 'soft_closed')
        throw invalidTransition(period.status, 'hard closed; soft close it first');
      const [earlier] = await tx
        .select({ name: fiscalPeriods.name })
        .from(fiscalPeriods)
        .where(
          scoped(scope).where(
            fiscalPeriods,
            and(
              lt(fiscalPeriods.startDate, period.startDate),
              ne(fiscalPeriods.status, 'hard_closed'),
            ),
          ),
        )
        .orderBy(asc(fiscalPeriods.startDate))
        .limit(1);
      if (earlier)
        throw new GlPeriodError('period_earlier_open', `Hard close ${earlier.name} first`);
      let sole = false;
      if (actor.id.toLowerCase() === period.softClosedBy?.toLowerCase()) {
        const others = await this.otherClosers(tx, scope, actor.id);
        if (others === null || others.length > 0) {
          throw new ForbiddenException({
            code: 'forbidden',
            reason: 'separation_of_duties',
            message: 'Another person must hard close a period you soft closed',
          });
        }
        if (!body.soleEligibleReason?.trim()) {
          throw new GlPeriodError(
            'sole_eligible_reason_required',
            'Nobody else may hard close this period, so you may do it yourself; give a reason',
          );
        }
        sole = true;
      }
      const results = await this.checks.runAll(tx, scope, period);
      const missing = results
        .filter((result) => !result.registered)
        .map((result) => result.key)
        .join(',');
      if (missing)
        throw new GlPeriodError(
          'close_check_missing',
          `No close check is installed for ${missing}`,
          { keys: missing },
        );
      const failed = results.filter((result) => result.result.ok === false);
      if (failed.length > 0) {
        const keys = failed.map((result) => result.key).join(',');
        throw new GlPeriodError(
          'period_has_blockers',
          `${failed.length} close check(s) are not done`,
          { keys },
        );
      }
      const now = new Date();
      const [updated] = await tx
        .update(fiscalPeriods)
        .set({
          status: 'hard_closed',
          hardClosedAt: now,
          hardClosedBy: actor.id,
          reopenRequestId: null,
          version: sql`${fiscalPeriods.version} + 1`,
          updatedAt: now,
        })
        .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
        .returning();
      if (!updated) throw notFound();
      await this.events.publish(tx, {
        type: 'fiscal_period.closed',
        entityId: id,
        payload: { periodId: id, name: period.name, endDate: period.endDate },
      });
      await this.audit.record(tx, {
        action: 'gl.period.hard_closed',
        entityType: 'fiscal_periods',
        entityId: id,
        ...(sole ? { meta: { soleEligibleReason: body.soleEligibleReason!.trim() } } : {}),
      });
      return fiscalPeriodDto(updated, null);
    });
  }

  async requestReopen(id: string, body: ReopenPeriodBody, key: string): Promise<FiscalPeriodDto> {
    try {
      return await this.command(
        'gl_period.reopen_request',
        key,
        id,
        body,
        200,
        async (tx, scope, actor) => {
          const period = await this.lockPeriod(tx, scope, id);
          this.assertVersion(period, body.expectedVersion);
          if (period.status !== 'hard_closed')
            throw invalidTransition(
              period.status,
              'reopened through a request; only a hard-closed period',
            );
          if (period.reopenRequestId !== null) {
            const [old] = await tx
              .select({ status: approvalRequests.status })
              .from(approvalRequests)
              .where(
                scoped(scope).where(
                  approvalRequests,
                  eq(approvalRequests.id, period.reopenRequestId),
                ),
              );
            if (old?.status === 'pending' || old?.status === 'blocked') {
              throw new GlPeriodError(
                'reopen_already_requested',
                `A reopen of ${period.name} is already waiting for approval`,
              );
            }
          }
          const [workflow] = await tx
            .select({ spec: workflowVersions.spec })
            .from(workflowDefinitions)
            .innerJoin(
              workflowVersions,
              eq(workflowVersions.id, workflowDefinitions.currentVersionId),
            )
            .where(
              and(
                eq(workflowDefinitions.tenantId, scope.tenantId),
                eq(workflowDefinitions.organizationId, scope.organizationId),
                eq(workflowDefinitions.documentType, GL_PERIOD_REOPEN_DOCUMENT_TYPE),
                eq(workflowVersions.status, 'published'),
              ),
            )
            .for('share');
          const workflowSpec =
            workflow === undefined ? undefined : WorkflowSpecSchema.safeParse(workflow.spec);
          if (
            workflowSpec?.success !== true ||
            !workflowSpec.data.steps.some((step) => step.kind === 'role' && step.role === 'founder')
          ) {
            throw new ConflictException({
              code: 'workflow_incompatible',
              message:
                'The period reopen workflow must include Founder approval. Ask an administrator to update it.',
            });
          }
          const soleFounder = await soleFounderOf(tx, scope);
          const sodExemptedUserIds =
            soleFounder?.toLowerCase() === actor.id.toLowerCase() ? [actor.id] : [];
          const approval = await this.approvals.submit(tx, {
            documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
            documentId: period.id,
            documentNumber: period.name,
            title: `Reopen ${period.name}`,
            snapshot: {
              periodId: period.id,
              name: period.name,
              startDate: period.startDate,
              endDate: period.endDate,
              hardClosedAt: period.hardClosedAt?.toISOString() ?? null,
              reason: body.reason,
            },
            facts: {},
            requesterUserId: actor.id,
            submittedByUserId: actor.id,
            sodUserIds: withoutSoleFounder([actor.id], soleFounder),
            ...(sodExemptedUserIds.length > 0 ? { sodExemptedUserIds } : {}),
          });
          if (approval.status === 'blocked') throw new NoEligibleApprover();
          const now = new Date();
          const [updated] = await tx
            .update(fiscalPeriods)
            .set({
              reopenRequestId: approval.requestId,
              lastReopenReason: body.reason,
              version: sql`${fiscalPeriods.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
            .returning();
          if (!updated) throw notFound();
          await this.audit.record(tx, {
            action: 'gl.period.reopen_requested',
            entityType: 'fiscal_periods',
            entityId: id,
            meta: { reason: body.reason, requestId: approval.requestId },
          });
          return fiscalPeriodDto(updated, null);
        },
      );
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: 'This reopen cannot be sent for approval: nobody can approve it',
        });
      }
      throw error;
    }
  }

  async getPolicy(): Promise<PeriodPolicyDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [books] = await tx
          .select({ lateDatePolicy: glBooks.lateDatePolicy, version: glBooks.version })
          .from(glBooks)
          .where(scoped(scope).where(glBooks));
        return books ?? { lateDatePolicy: 'first_open_period', version: 1 };
      },
      READ_ONLY,
    );
  }

  setPolicy(body: SetPeriodPolicyBody, key: string): Promise<PeriodPolicyDto> {
    return this.command('gl_period_policy.set', key, null, body, 200, async (tx, scope) => {
      await tx.insert(glBooks).values(scope).onConflictDoNothing();
      const [books] = await tx
        .select()
        .from(glBooks)
        .where(scoped(scope).where(glBooks))
        .for('update');
      if (books === undefined) throw new Error('gl_books row was not created');
      this.assertVersion(books, body.expectedVersion);
      const [updated] = await tx
        .update(glBooks)
        .set({
          lateDatePolicy: body.lateDatePolicy,
          version: sql`${glBooks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(glBooks))
        .returning({ lateDatePolicy: glBooks.lateDatePolicy, version: glBooks.version });
      if (updated === undefined) throw new Error('gl_books update returned no row');
      await this.audit.record(tx, {
        action: 'gl.books.settings_changed',
        entityType: 'gl_books',
        entityId: scope.organizationId,
        before: { lateDatePolicy: books.lateDatePolicy },
        after: { lateDatePolicy: updated.lateDatePolicy },
      });
      return updated;
    });
  }

  async approveReopen(
    tx: DbTransaction,
    periodId: string,
    decision: { requestId: string; snapshot: unknown },
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const period = await this.lockPeriod(tx, scope, periodId);
    if (period.status !== 'hard_closed' && period.reopenRequestId === decision.requestId) {
      return;
    }
    const snapshot = decision.snapshot as { periodId?: unknown; hardClosedAt?: unknown } | null;
    const [request] = await tx
      .select({
        status: approvalRequests.status,
        documentId: approvalRequests.documentId,
        documentType: approvalRequests.documentType,
      })
      .from(approvalRequests)
      .where(scoped(scope).where(approvalRequests, eq(approvalRequests.id, decision.requestId)));
    if (
      period.status !== 'hard_closed' ||
      period.reopenRequestId !== decision.requestId ||
      request?.status !== 'approved' ||
      request.documentType !== GL_PERIOD_REOPEN_DOCUMENT_TYPE ||
      request.documentId !== period.id ||
      snapshot?.periodId !== period.id ||
      snapshot.hardClosedAt !== (period.hardClosedAt?.toISOString() ?? null)
    ) {
      throw invalidTransition(period.status, 'reopened from an outdated request');
    }
    const [updated] = await tx
      .update(fiscalPeriods)
      .set({
        status: 'soft_closed',
        hardClosedAt: null,
        hardClosedBy: null,
        version: sql`${fiscalPeriods.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, period.id)))
      .returning();
    if (updated === undefined) return;
    await this.audit.record(tx, {
      action: 'gl.period.reopen_approved',
      entityType: 'fiscal_periods',
      entityId: period.id,
      meta: { requestId: decision.requestId },
    });
  }

  private assertStaff(principal: ReturnType<GlPeriodsCaller['current']>['principal']): void {
    if (principal.orgKind !== 'staff' || principal.status !== 'active') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: principal.status === 'active' ? 'no_permission' : 'inactive_user',
      });
    }
  }

  private assertEditor(): { scope: TxScope; actor: Actor } {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    if (actor.kind !== 'user')
      throw new ForbiddenException({
        code: 'forbidden',
        reason: 'no_permission',
        message: 'Forbidden',
      });
    return { scope, actor };
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.assertEditor();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async lockPeriod(tx: DbTransaction, scope: TxScope, id: string): Promise<PeriodRow> {
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
      .for('update');
    if (period === undefined) throw notFound();
    return period;
  }

  private assertVersion(row: { version: number }, expected: number): void {
    if (row.version !== expected) throw conflict('This period changed since you opened it');
  }

  private async otherClosers(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<string[] | null> {
    const cache = this.roleCache;
    if (cache === undefined) return null;
    return otherEligibleUsers(
      tx,
      {
        grants: {
          grantsFor: (tenantId, organizationId, roles, level, on) =>
            cache.grantsFor(tenantId, organizationId, roles, level, on),
        },
      },
      scope,
      'gl.period.close',
      { excludeUserIds: [userId], entityScoped: true },
    );
  }
}
