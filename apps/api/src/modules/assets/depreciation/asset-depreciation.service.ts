import {
  ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
  type AssetDepreciationLineDto,
  type AssetDepreciationRunDetailDto,
  type AssetDepreciationRunDto,
  type CloseCheckResult,
  type CreateDepreciationRunBody,
  type ReasonVersionBody,
  type VersionBody,
} from '@bos/contracts';
import {
  assetClasses,
  assetDepreciationLines,
  assetDepreciationRuns,
  assetDisposals,
  fixedAssets,
  fiscalPeriods,
} from '@bos/db';
import { Dec, moneyToString } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, lt, ne, notExists, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { readBooks } from '../../gl/engine/journal-builder';
import { LedgerService } from '../../ledger/ledger.service';
import { kathmanduDay } from '../../receivables/receivables.rules';
import { ApprovalsService } from '../../approvals/requests.service';
import { AssetDepreciationError } from './asset-depreciation.errors';
import { AssetDepreciationCaller } from './asset-depreciation.caller';
import { groupComponents, monthlyAmount } from './depreciation';

type RunRow = typeof assetDepreciationRuns.$inferSelect;
type PeriodRow = typeof fiscalPeriods.$inferSelect;
type NewLine = {
  assetId: string;
  assetClassId: string;
  costCenterId: string | null;
  openingNbv: string;
  amount: string;
  closingNbv: string;
};

const notFound = (message: string) => new NotFoundException({ code: 'not_found', message });
const conflict = (code: string, message: string, details?: Record<string, string | number>) =>
  new ConflictException({ code, message, ...(details === undefined ? {} : { details }) });
const invalidTransition = (message: string) => conflict('invalid_transition', message);
const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });

class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

function uniqueConstraint(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const row = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
      driverError?: unknown;
    };
    if (row.code === '23505' && typeof row.constraint === 'string') return row.constraint;
    current = row.driverError ?? row.cause;
  }
  return null;
}

function addDays(date: string, delta: number): string {
  const day = new Date(`${date}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + delta);
  return day.toISOString().slice(0, 10);
}

function totalOf(lines: readonly { amount: string }[]): string {
  return moneyToString(lines.reduce((total, line) => total.plus(line.amount), new Dec(0)));
}

function runDto(run: RunRow, periodName: string, lineCount: number): AssetDepreciationRunDto {
  return {
    id: run.id,
    fiscalPeriodId: run.fiscalPeriodId,
    status: run.status,
    isTrial: run.isTrial,
    approvalRequestId: run.approvalRequestId,
    preparedBy: run.preparedBy,
    postedAt: run.postedAt?.toISOString() ?? null,
    totalNpr: run.totalNpr,
    version: run.version,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    periodName,
    lineCount,
  };
}

@Injectable()
export class AssetDepreciationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AssetDepreciationCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly ledger: LedgerService,
  ) {}

  async list(query: {
    limit: number;
    offset: number;
  }): Promise<{ items: AssetDepreciationRunDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const read = async (tx: DbTransaction) => {
      const rows = await tx
        .select({ run: assetDepreciationRuns, periodName: fiscalPeriods.name })
        .from(assetDepreciationRuns)
        .innerJoin(
          fiscalPeriods,
          and(
            eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
            eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
            eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
          ),
        )
        .where(
          and(
            eq(assetDepreciationRuns.tenantId, scope.tenantId),
            eq(assetDepreciationRuns.organizationId, scope.organizationId),
          ),
        )
        .orderBy(desc(fiscalPeriods.startDate), desc(assetDepreciationRuns.createdAt))
        .limit(query.limit)
        .offset(query.offset);
      const ids = rows.map(({ run }) => run.id);
      const counts = ids.length
        ? await tx
            .select({ runId: assetDepreciationLines.runId, count: sql<number>`count(*)::int` })
            .from(assetDepreciationLines)
            .where(
              and(
                eq(assetDepreciationLines.tenantId, scope.tenantId),
                eq(assetDepreciationLines.organizationId, scope.organizationId),
                inArray(assetDepreciationLines.runId, ids),
              ),
            )
            .groupBy(assetDepreciationLines.runId)
        : [];
      const countByRun = new Map(counts.map((row) => [row.runId, row.count]));
      const [totalRow] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(assetDepreciationRuns)
        .where(
          and(
            eq(assetDepreciationRuns.tenantId, scope.tenantId),
            eq(assetDepreciationRuns.organizationId, scope.organizationId),
          ),
        );
      return {
        items: rows.map(({ run, periodName }) =>
          runDto(run, periodName, countByRun.get(run.id) ?? 0),
        ),
        total: totalRow?.total ?? 0,
      };
    };
    return withTx(this.db, scope, actor, read, READ_ONLY);
  }

  async detail(id: string): Promise<AssetDepreciationRunDetailDto> {
    const { scope, actor } = this.caller.current();
    const read = async (tx: DbTransaction) => this.detailInTx(tx, scope, id);
    return withTx(this.db, scope, actor, read, READ_ONLY);
  }

  async create(
    body: CreateDepreciationRunBody,
    key: string,
  ): Promise<AssetDepreciationRunDetailDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await this.command(
        'asset_depreciation_run.create',
        key,
        null,
        body,
        201,
        async (tx) => {
          const period = await this.period(tx, scope, body.fiscalPeriodId);
          if (period.status === 'hard_closed') {
            throw new AssetDepreciationError(
              'PERIOD_CLOSED',
              `${period.name} is closed. Use a date in an open period.`,
              { periodName: period.name },
            );
          }
          if (period.startDate > kathmanduDay(new Date())) {
            throw badRequest('This period has not started yet');
          }
          const [existing] = await tx
            .select({ id: assetDepreciationRuns.id })
            .from(assetDepreciationRuns)
            .where(
              and(
                eq(assetDepreciationRuns.tenantId, scope.tenantId),
                eq(assetDepreciationRuns.organizationId, scope.organizationId),
                eq(assetDepreciationRuns.fiscalPeriodId, period.id),
                inArray(assetDepreciationRuns.status, ['draft', 'pending_approval', 'posted']),
              ),
            )
            .limit(1);
          if (existing) {
            throw new AssetDepreciationError(
              'DEPRECIATION_RUN_EXISTS',
              'A depreciation run for this period already exists',
            );
          }
          const [later] = await tx
            .select({ id: assetDepreciationRuns.id })
            .from(assetDepreciationRuns)
            .innerJoin(
              fiscalPeriods,
              and(
                eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
                eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
                eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
              ),
            )
            .where(
              and(
                eq(assetDepreciationRuns.tenantId, scope.tenantId),
                eq(assetDepreciationRuns.organizationId, scope.organizationId),
                eq(assetDepreciationRuns.status, 'posted'),
                sql`${fiscalPeriods.startDate} > ${period.startDate}`,
              ),
            )
            .limit(1);
          if (later) {
            throw invalidTransition('A depreciation run for a later period is already posted');
          }

          const books = await this.books(tx, scope);
          const previous = await this.previousPeriod(tx, scope, period);
          if (
            previous &&
            (books.booksStartDate === null || previous.startDate >= books.booksStartDate)
          ) {
            const [eligible] = await tx
              .select({ id: fixedAssets.id })
              .from(fixedAssets)
              .innerJoin(
                assetClasses,
                and(
                  eq(assetClasses.tenantId, fixedAssets.tenantId),
                  eq(assetClasses.organizationId, fixedAssets.organizationId),
                  eq(assetClasses.id, fixedAssets.assetClassId),
                ),
              )
              .where(
                and(
                  eq(fixedAssets.tenantId, scope.tenantId),
                  eq(fixedAssets.organizationId, scope.organizationId),
                  eq(fixedAssets.status, 'active'),
                  ne(assetClasses.method, 'none'),
                  sql`${fixedAssets.inServiceOn} <= ${previous.startDate}`,
                ),
              )
              .limit(1);
            const [previousRun] = await tx
              .select({ id: assetDepreciationRuns.id })
              .from(assetDepreciationRuns)
              .where(
                and(
                  eq(assetDepreciationRuns.tenantId, scope.tenantId),
                  eq(assetDepreciationRuns.organizationId, scope.organizationId),
                  eq(assetDepreciationRuns.fiscalPeriodId, previous.id),
                  eq(assetDepreciationRuns.status, 'posted'),
                ),
              )
              .limit(1);
            if (eligible && !previousRun) {
              throw new AssetDepreciationError(
                'DEPRECIATION_EARLIER_PERIOD_OPEN',
                'Run depreciation for the earlier period first',
                { periodName: previous.name },
              );
            }
          }
          if (body.isTrial && books.state === 'live') {
            throw badRequest('The books are live, so a depreciation run cannot be a trial run');
          }

          const lines = await this.computeLines(tx, scope, period);
          const totalNpr = totalOf(lines);
          const [run] = await tx
            .insert(assetDepreciationRuns)
            .values({
              ...scope,
              fiscalPeriodId: period.id,
              status: 'draft',
              isTrial: books.state !== 'live',
              preparedBy: actor.id,
              totalNpr,
            })
            .returning();
          if (!run) throw new Error('depreciation run insert returned no row');
          if (lines.length > 0) {
            await tx
              .insert(assetDepreciationLines)
              .values(lines.map((line) => ({ ...scope, runId: run.id, ...line })));
          }
          await this.audit.record(tx, {
            action: 'asset.depreciation_run.created',
            entityType: 'asset_depreciation_run',
            entityId: run.id,
            meta: { periodId: period.id, totalNpr, lineCount: lines.length },
          });
          return this.detailInTx(tx, scope, run.id);
        },
      );
    } catch (error) {
      if (uniqueConstraint(error) === 'asset_depreciation_runs_tenant_org_period_draft_unique') {
        throw new AssetDepreciationError(
          'DEPRECIATION_RUN_EXISTS',
          'A depreciation run for this period already exists',
        );
      }
      throw error;
    }
  }

  async submit(id: string, body: VersionBody, key: string): Promise<AssetDepreciationRunDetailDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await this.command('asset_depreciation_run.submit', key, id, body, 200, async (tx) => {
        const run = await this.lockRun(tx, scope, id);
        if (run.version !== body.expectedVersion) {
          throw conflict('conflict', 'The record changed since you opened it');
        }
        if (run.status !== 'draft') throw invalidTransition('Only a draft run can be submitted');
        const period = await this.period(tx, scope, run.fiscalPeriodId);
        if (period.status === 'hard_closed') {
          throw new AssetDepreciationError(
            'PERIOD_CLOSED',
            `${period.name} is closed. Use a date in an open period.`,
            { periodName: period.name },
          );
        }
        await tx
          .delete(assetDepreciationLines)
          .where(
            and(
              eq(assetDepreciationLines.tenantId, scope.tenantId),
              eq(assetDepreciationLines.organizationId, scope.organizationId),
              eq(assetDepreciationLines.runId, run.id),
            ),
          );
        const lines = await this.computeLines(tx, scope, period);
        if (lines.length > 0) {
          await tx
            .insert(assetDepreciationLines)
            .values(lines.map((line) => ({ ...scope, runId: run.id, ...line })));
        }
        const totalNpr = totalOf(lines);
        const books = await this.books(tx, scope);
        const isTrial = books.state !== 'live';
        if (!isTrial) {
          const classIds = [...new Set(lines.map((line) => line.assetClassId))];
          if (classIds.length > 0) {
            const examples = await tx
              .selectDistinct({ name: assetClasses.name })
              .from(assetClasses)
              .where(
                and(
                  eq(assetClasses.tenantId, scope.tenantId),
                  eq(assetClasses.organizationId, scope.organizationId),
                  inArray(assetClasses.id, classIds),
                  eq(assetClasses.isExample, true),
                ),
              )
              .orderBy(asc(assetClasses.name));
            if (examples.length > 0) {
              throw new AssetDepreciationError(
                'DEPRECIATION_EXAMPLE_CONFIG',
                'Some asset classes are still examples that an accountant has not reviewed',
                { classes: examples.map((example) => example.name).join(', ') },
              );
            }
          }
        }
        const approval = await this.approvals.submit(tx, {
          documentType: ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE,
          documentId: run.id,
          documentNumber: period.name,
          title: `Depreciation run ${period.name}`,
          snapshot: { periodName: period.name, totalNpr, lineCount: lines.length, isTrial },
          facts: { amountNpr: totalNpr },
          requesterUserId: run.preparedBy,
          submittedByUserId: actor.id,
          sodUserIds: [...new Set([run.preparedBy, actor.id])],
        });
        if (approval.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
        const updatedAt = new Date();
        await tx
          .update(assetDepreciationRuns)
          .set({
            status: 'pending_approval',
            approvalRequestId: approval.requestId,
            totalNpr,
            isTrial,
            version: sql`${assetDepreciationRuns.version} + 1`,
            updatedAt,
          })
          .where(
            and(
              eq(assetDepreciationRuns.tenantId, scope.tenantId),
              eq(assetDepreciationRuns.organizationId, scope.organizationId),
              eq(assetDepreciationRuns.id, run.id),
            ),
          );
        await this.audit.record(tx, {
          action: 'asset.depreciation_run.submitted',
          entityType: 'asset_depreciation_run',
          entityId: run.id,
          meta: { requestId: approval.requestId, totalNpr },
        });
        return this.detailInTx(tx, scope, run.id);
      });
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: `This depreciation run cannot be submitted: ${error.reason}`,
        });
      }
      if (uniqueConstraint(error) === 'asset_depreciation_runs_tenant_org_period_live_unique') {
        throw new AssetDepreciationError(
          'DEPRECIATION_RUN_EXISTS',
          'A depreciation run for this period already exists',
        );
      }
      throw error;
    }
  }

  async decide(
    tx: DbTransaction,
    runId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const { scope } = ctx;
    const actor: Actor = {
      kind: ctx.actorKind as Actor['kind'],
      id: ctx.actorId,
      correlationId: `asset_depreciation_run:${runId}`,
    };
    const run = await this.lockRun(tx, scope, runId, false);
    if (run.status === 'posted' && outcome === 'approved') return;
    if (run.status !== 'pending_approval') {
      throw invalidTransition('The depreciation run is not waiting for a decision');
    }
    if (outcome === 'returned' || outcome === 'rejected') {
      await tx
        .update(assetDepreciationRuns)
        .set({
          status: 'draft',
          version: sql`${assetDepreciationRuns.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(assetDepreciationRuns.tenantId, scope.tenantId),
            eq(assetDepreciationRuns.organizationId, scope.organizationId),
            eq(assetDepreciationRuns.id, run.id),
          ),
        );
      return;
    }

    const period = await this.period(tx, scope, run.fiscalPeriodId);
    const lines = await tx
      .select()
      .from(assetDepreciationLines)
      .where(
        and(
          eq(assetDepreciationLines.tenantId, scope.tenantId),
          eq(assetDepreciationLines.organizationId, scope.organizationId),
          eq(assetDepreciationLines.runId, run.id),
        ),
      );
    const grouped = groupComponents(lines);
    const components = grouped.map((line) => ({
      key: 'depreciation',
      amount: line.amount,
      amountNpr: line.amount,
      link: { ownerType: 'asset_class', ownerId: line.assetClassId },
      ...(line.costCenterId === null ? {} : { dims: { costCenterId: line.costCenterId } }),
      memo: `Depreciation ${period.name}`,
    }));
    if (components.length > 0) {
      await this.ledger.recordPosting(tx, scope, actor, {
        eventType: 'finance.depreciation.posted',
        sourceType: 'asset_depreciation_run',
        sourceId: run.id,
        accountingDate: period.endDate,
        documentDate: period.endDate,
        documentNumber: period.name,
        currency: 'NPR',
        fxRate: '1',
        components,
      });
    }
    const postedAt = new Date();
    await tx
      .update(assetDepreciationRuns)
      .set({
        status: 'posted',
        postedAt,
        version: sql`${assetDepreciationRuns.version} + 1`,
        updatedAt: postedAt,
      })
      .where(
        and(
          eq(assetDepreciationRuns.tenantId, scope.tenantId),
          eq(assetDepreciationRuns.organizationId, scope.organizationId),
          eq(assetDepreciationRuns.id, run.id),
        ),
      );
    await this.audit.record(tx, {
      action: 'asset.depreciation_run.posted',
      entityType: 'asset_depreciation_run',
      entityId: run.id,
      meta: { totalNpr: run.totalNpr, components: components.length },
    });
  }

  async reverse(
    id: string,
    body: ReasonVersionBody,
    key: string,
  ): Promise<AssetDepreciationRunDetailDto> {
    const { scope, actor } = this.caller.current();
    return this.command('asset_depreciation_run.reverse', key, id, body, 200, async (tx) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion) {
        throw conflict('conflict', 'The record changed since you opened it');
      }
      if (run.status !== 'posted') throw invalidTransition('Only a posted run can be reversed');
      const period = await this.period(tx, scope, run.fiscalPeriodId);
      const [later] = await tx
        .select({ id: assetDepreciationRuns.id })
        .from(assetDepreciationRuns)
        .innerJoin(
          fiscalPeriods,
          and(
            eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
            eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
            eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
          ),
        )
        .where(
          and(
            eq(assetDepreciationRuns.tenantId, scope.tenantId),
            eq(assetDepreciationRuns.organizationId, scope.organizationId),
            eq(assetDepreciationRuns.status, 'posted'),
            sql`${fiscalPeriods.startDate} > ${period.startDate}`,
          ),
        )
        .limit(1);
      if (later) {
        throw new AssetDepreciationError(
          'DEPRECIATION_LATER_RUN_EXISTS',
          'A later depreciation run exists, so this one cannot be reversed',
        );
      }
      const assetIds = await tx
        .select({ assetId: assetDepreciationLines.assetId })
        .from(assetDepreciationLines)
        .where(
          and(
            eq(assetDepreciationLines.tenantId, scope.tenantId),
            eq(assetDepreciationLines.organizationId, scope.organizationId),
            eq(assetDepreciationLines.runId, run.id),
          ),
        );
      if (assetIds.length > 0) {
        const [disposed] = await tx
          .select({ id: assetDisposals.id })
          .from(assetDisposals)
          .where(
            and(
              eq(assetDisposals.tenantId, scope.tenantId),
              eq(assetDisposals.organizationId, scope.organizationId),
              eq(assetDisposals.status, 'posted'),
              inArray(
                assetDisposals.assetId,
                assetIds.map(({ assetId }) => assetId),
              ),
            ),
          )
          .limit(1);
        if (disposed) throw invalidTransition('An asset of this run has been disposed of');
      }
      const today = kathmanduDay(new Date());
      if (new Dec(run.totalNpr).gt(0)) {
        await this.ledger.recordPosting(tx, scope, actor, {
          eventType: 'finance.depreciation.reversed',
          sourceType: 'asset_depreciation_run',
          sourceId: run.id,
          accountingDate: today,
          documentDate: today,
          documentNumber: period.name,
          currency: 'NPR',
          fxRate: '1',
          components: [],
          reverses: {
            sourceType: 'asset_depreciation_run',
            sourceId: run.id,
            eventType: 'finance.depreciation.posted',
          },
        });
      }
      await tx
        .update(assetDepreciationRuns)
        .set({
          status: 'reversed',
          version: sql`${assetDepreciationRuns.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(assetDepreciationRuns.tenantId, scope.tenantId),
            eq(assetDepreciationRuns.organizationId, scope.organizationId),
            eq(assetDepreciationRuns.id, run.id),
          ),
        );
      await this.audit.record(tx, {
        action: 'asset.depreciation_run.reversed',
        entityType: 'asset_depreciation_run',
        entityId: run.id,
        meta: { reason: body.reason },
      });
      return this.detailInTx(tx, scope, run.id);
    });
  }

  async closeCheck(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult> {
    const [run] = await tx
      .select({ id: assetDepreciationRuns.id })
      .from(assetDepreciationRuns)
      .where(
        and(
          eq(assetDepreciationRuns.tenantId, scope.tenantId),
          eq(assetDepreciationRuns.organizationId, scope.organizationId),
          eq(assetDepreciationRuns.fiscalPeriodId, period.id),
          eq(assetDepreciationRuns.status, 'posted'),
        ),
      )
      .limit(1);
    if (run) return { ok: true, blockers: 0, detail: 'Depreciation posted' };
    const [eligible] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(fixedAssets)
      .innerJoin(
        assetClasses,
        and(
          eq(assetClasses.tenantId, fixedAssets.tenantId),
          eq(assetClasses.organizationId, fixedAssets.organizationId),
          eq(assetClasses.id, fixedAssets.assetClassId),
        ),
      )
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.status, 'active'),
          ne(assetClasses.method, 'none'),
          sql`${fixedAssets.inServiceOn} <= ${period.startDate}`,
        ),
      );
    if ((eligible?.count ?? 0) === 0) {
      return { ok: true, blockers: 0, detail: 'No assets to depreciate' };
    }
    return {
      ok: false,
      blockers: 1,
      detail: 'Depreciation for this period is not posted',
      link: '/assets/depreciation',
    };
  }

  private async computeLines(
    tx: DbTransaction,
    scope: TxScope,
    period: PeriodRow,
  ): Promise<NewLine[]> {
    const assets = await tx
      .select({ asset: fixedAssets, assetClass: assetClasses })
      .from(fixedAssets)
      .innerJoin(
        assetClasses,
        and(
          eq(assetClasses.tenantId, fixedAssets.tenantId),
          eq(assetClasses.organizationId, fixedAssets.organizationId),
          eq(assetClasses.id, fixedAssets.assetClassId),
        ),
      )
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.status, 'active'),
          ne(assetClasses.method, 'none'),
          sql`${fixedAssets.inServiceOn} <= ${period.startDate}`,
          notExists(
            tx
              .select({ id: assetDisposals.id })
              .from(assetDisposals)
              .where(
                and(
                  eq(assetDisposals.tenantId, scope.tenantId),
                  eq(assetDisposals.organizationId, scope.organizationId),
                  eq(assetDisposals.assetId, fixedAssets.id),
                  inArray(assetDisposals.status, ['pending_approval', 'posted']),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(fixedAssets.id))
      .for('update');

    const lines: NewLine[] = [];
    for (const { asset, assetClass } of assets) {
      const [accumulated] = await tx
        .select({ amount: sql<string>`coalesce(sum(${assetDepreciationLines.amount}), 0)::text` })
        .from(assetDepreciationLines)
        .innerJoin(
          assetDepreciationRuns,
          and(
            eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
            eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
            eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
          ),
        )
        .innerJoin(
          fiscalPeriods,
          and(
            eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
            eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
            eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
          ),
        )
        .where(
          and(
            eq(assetDepreciationLines.tenantId, scope.tenantId),
            eq(assetDepreciationLines.organizationId, scope.organizationId),
            eq(assetDepreciationLines.assetId, asset.id),
            eq(assetDepreciationRuns.status, 'posted'),
            lt(fiscalPeriods.endDate, period.startDate),
          ),
        );
      const accumulatedBefore = new Dec(asset.openingAccumulated).plus(accumulated?.amount ?? '0');
      const openingNbv = moneyToString(new Dec(asset.cost).minus(accumulatedBefore));
      const amount = monthlyAmount(
        {
          cost: asset.cost,
          method: assetClass.method,
          usefulLifeMonths: assetClass.usefulLifeMonths,
          rateBp: assetClass.rateBp,
          residualPct: assetClass.residualPct,
        },
        openingNbv,
      );
      if (amount === '0.00') continue;
      lines.push({
        assetId: asset.id,
        assetClassId: asset.assetClassId,
        costCenterId: asset.costCenterId,
        openingNbv,
        amount,
        closingNbv: moneyToString(new Dec(openingNbv).minus(amount)),
      });
    }
    return lines;
  }

  private async books(tx: DbTransaction, scope: TxScope) {
    return readBooks(tx, scope);
  }

  private async period(tx: DbTransaction, scope: TxScope, id: string): Promise<PeriodRow> {
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.tenantId, scope.tenantId),
          eq(fiscalPeriods.organizationId, scope.organizationId),
          eq(fiscalPeriods.id, id),
        ),
      )
      .limit(1);
    if (!period) throw notFound('Fiscal period not found');
    return period;
  }

  private async previousPeriod(
    tx: DbTransaction,
    scope: TxScope,
    period: PeriodRow,
  ): Promise<PeriodRow | null> {
    const [previous] = await tx
      .select()
      .from(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.tenantId, scope.tenantId),
          eq(fiscalPeriods.organizationId, scope.organizationId),
          eq(fiscalPeriods.endDate, addDays(period.startDate, -1)),
        ),
      )
      .limit(1);
    return previous ?? null;
  }

  private async lockRun(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    notFoundError = true,
  ): Promise<RunRow> {
    const [run] = await tx
      .select()
      .from(assetDepreciationRuns)
      .where(
        and(
          eq(assetDepreciationRuns.tenantId, scope.tenantId),
          eq(assetDepreciationRuns.organizationId, scope.organizationId),
          eq(assetDepreciationRuns.id, id),
        ),
      )
      .for('update');
    if (!run) {
      if (!notFoundError) throw new Error('depreciation run not found');
      throw notFound('Depreciation run not found');
    }
    return run;
  }

  private async detailInTx(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<AssetDepreciationRunDetailDto> {
    const [row] = await tx
      .select({ run: assetDepreciationRuns, periodName: fiscalPeriods.name })
      .from(assetDepreciationRuns)
      .innerJoin(
        fiscalPeriods,
        and(
          eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
          eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
          eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
        ),
      )
      .where(
        and(
          eq(assetDepreciationRuns.tenantId, scope.tenantId),
          eq(assetDepreciationRuns.organizationId, scope.organizationId),
          eq(assetDepreciationRuns.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound('Depreciation run not found');
    const lineRows = await tx
      .select({
        line: assetDepreciationLines,
        assetNumber: fixedAssets.number,
        assetName: fixedAssets.name,
      })
      .from(assetDepreciationLines)
      .innerJoin(
        fixedAssets,
        and(
          eq(fixedAssets.tenantId, assetDepreciationLines.tenantId),
          eq(fixedAssets.organizationId, assetDepreciationLines.organizationId),
          eq(fixedAssets.id, assetDepreciationLines.assetId),
        ),
      )
      .where(
        and(
          eq(assetDepreciationLines.tenantId, scope.tenantId),
          eq(assetDepreciationLines.organizationId, scope.organizationId),
          eq(assetDepreciationLines.runId, id),
        ),
      )
      .orderBy(asc(fixedAssets.number));
    const lines: AssetDepreciationLineDto[] = lineRows.map(({ line, assetNumber, assetName }) => ({
      id: line.id,
      runId: line.runId,
      assetId: line.assetId,
      assetClassId: line.assetClassId,
      costCenterId: line.costCenterId,
      openingNbv: line.openingNbv,
      amount: line.amount,
      closingNbv: line.closingNbv,
      createdAt: line.createdAt.toISOString(),
      assetNumber,
      assetName,
    }));
    return { ...runDto(row.run, row.periodName, lines.length), lines };
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    const run = async (tx: DbTransaction): Promise<T> => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx) }),
      );
      return done.response;
    };
    return withTx(this.db, scope, actor, run);
  }
}
