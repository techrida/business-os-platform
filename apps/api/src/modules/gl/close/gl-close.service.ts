import {
  type CloseCheckResult,
  type CloseChecklistDto,
  type CloseItemDto,
  type PeriodCloseItemKey,
  type SignCloseItemBody,
  type WaiveCloseItemBody,
  PERIOD_CLOSE_ITEM_KEYS,
} from '@bos/contracts';
import {
  fiscalPeriods,
  glBooks,
  periodBalances,
  periodCloseChecklists,
  periodCloseItems,
  scoped,
  users,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import {
  GlPeriodError,
  GlPeriodsService,
  type PeriodCloseHook,
} from '../periods/gl-periods.service';
import { fiscalPeriodDto } from '../periods/gl-periods.rules';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseError } from './gl-close.errors';
import {
  CLOSE_ITEM_LABELS,
  canHardClose,
  isWaivable,
  itemBlocksHardClose,
  sameResult,
} from './gl-close.rules';
import { GlYearCloseService } from './gl-year-close.service';

export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;
type ChecklistRow = typeof periodCloseChecklists.$inferSelect;
type ItemRow = typeof periodCloseItems.$inferSelect;
type RefreshedItem = ItemRow & { checkInstalled: boolean };

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Period not found' });
const conflict = () =>
  new ConflictException({ code: 'conflict', message: 'This item changed since you opened it' });
const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

@Injectable()
export class GlCloseService implements PeriodCloseHook, OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlCloseCaller,
    private readonly audit: AuditService,
    private readonly checks: CloseCheckRegistry,
    private readonly periods: GlPeriodsService,
    private readonly years: GlYearCloseService,
  ) {}

  onModuleInit(): void {
    this.periods.setCloseHook(this);
  }

  async getChecklist(periodId: string): Promise<CloseChecklistDto> {
    const { principal, scope, actor } = this.caller.current();
    if (
      principal.orgKind !== 'staff' ||
      (!can(principal, 'gl.period.close').allowed && !can(principal, 'gl.report.read').allowed)
    ) {
      throw forbidden();
    }
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [period] = await tx
          .select()
          .from(fiscalPeriods)
          .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, periodId)));
        if (period === undefined) throw notFound();
        const { checklist, items } = await this.ensureChecklist(tx, scope, period);
        const refreshed = await this.refresh(tx, scope, period, items);
        return this.toDto(tx, scope, period, checklist, refreshed);
      },
      READ_ONLY,
    );
  }

  sign(
    periodId: string,
    key: PeriodCloseItemKey,
    body: SignCloseItemBody,
    idemKey: string,
  ): Promise<CloseChecklistDto> {
    return this.command(
      'gl_close_item.sign',
      idemKey,
      periodId,
      body,
      200,
      async (tx, scope, actor) => {
        const period = await this.lockPeriod(tx, scope, periodId);
        if (period.status !== 'soft_closed') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: `A ${period.status} period cannot be signed off`,
          });
        }
        const { checklist, items } = await this.ensureChecklist(tx, scope, period);
        const item = items.find((row) => row.key === key);
        if (item === undefined) throw notFound();
        if (item.version !== body.expectedVersion) throw conflict();

        const results = await this.checks.runAll(tx, scope, {
          id: period.id,
          startDate: period.startDate,
          endDate: period.endDate,
        });
        const entry = results.find((r) => r.key === key);
        if (entry === undefined) throw new Error(`close check entry for ${key} is missing`);
        await tx
          .update(periodCloseItems)
          .set({
            checkResult: entry.result,
            blockerCount: entry.result.blockers,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(periodCloseItems, eq(periodCloseItems.id, item.id)));

        if (!entry.registered) {
          throw new GlPeriodError('close_check_missing', `No close check is installed for ${key}`, {
            keys: key,
          });
        }
        if (entry.result.ok === false) {
          throw new GlCloseError(
            'close_item_has_blockers',
            `${CLOSE_ITEM_LABELS[key]} still has ${entry.result.blockers} blocker(s); fix them or waive the item with a reason`,
            { key },
          );
        }

        const now = new Date();
        await tx
          .update(periodCloseItems)
          .set({
            state: 'done',
            signedBy: actor.id,
            signedAt: now,
            note: body.note?.trim() || null,
            version: sql`${periodCloseItems.version} + 1`,
            updatedAt: now,
          })
          .where(scoped(scope).where(periodCloseItems, eq(periodCloseItems.id, item.id)));

        const after = await this.reload(tx, scope, period);
        if (after.items.every((row) => row.state === 'done' || row.state === 'waived')) {
          await tx
            .update(periodCloseChecklists)
            .set({
              status: 'complete',
              version: sql`${periodCloseChecklists.version} + 1`,
              updatedAt: now,
            })
            .where(
              scoped(scope).where(
                periodCloseChecklists,
                eq(periodCloseChecklists.id, checklist.id),
              ),
            );
        }
        await this.audit.record(tx, {
          action: 'gl.close_item.signed',
          entityType: 'period_close_items',
          entityId: item.id,
          before: { state: item.state },
          after: { state: 'done' },
          meta: { periodId, key },
        });
        const final = await this.reload(tx, scope, period);
        const refreshed = await this.refresh(tx, scope, period, final.items);
        return this.toDto(tx, scope, period, final.checklist, refreshed);
      },
    );
  }

  waive(
    periodId: string,
    key: PeriodCloseItemKey,
    body: WaiveCloseItemBody,
    idemKey: string,
  ): Promise<CloseChecklistDto> {
    return this.command(
      'gl_close_item.waive',
      idemKey,
      periodId,
      body,
      200,
      async (tx, scope, actor) => {
        const period = await this.lockPeriod(tx, scope, periodId);
        if (period.status !== 'soft_closed') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: `A ${period.status} period cannot be signed off`,
          });
        }
        const { checklist, items } = await this.ensureChecklist(tx, scope, period);
        const item = items.find((row) => row.key === key);
        if (item === undefined) throw notFound();
        if (item.version !== body.expectedVersion) throw conflict();
        if (!isWaivable(key)) {
          throw new GlCloseError(
            'close_item_not_waivable',
            `${CLOSE_ITEM_LABELS[key]} cannot be waived`,
            {
              key,
            },
          );
        }
        const note = body.note.trim();
        const now = new Date();
        await tx
          .update(periodCloseItems)
          .set({
            state: 'waived',
            signedBy: actor.id,
            signedAt: now,
            note,
            version: sql`${periodCloseItems.version} + 1`,
            updatedAt: now,
          })
          .where(scoped(scope).where(periodCloseItems, eq(periodCloseItems.id, item.id)));

        const after = await this.reload(tx, scope, period);
        if (after.items.every((row) => row.state === 'done' || row.state === 'waived')) {
          await tx
            .update(periodCloseChecklists)
            .set({
              status: 'complete',
              version: sql`${periodCloseChecklists.version} + 1`,
              updatedAt: now,
            })
            .where(
              scoped(scope).where(
                periodCloseChecklists,
                eq(periodCloseChecklists.id, checklist.id),
              ),
            );
        }
        await this.audit.record(tx, {
          action: 'gl.close_item.waived',
          entityType: 'period_close_items',
          entityId: item.id,
          before: { state: item.state },
          after: { state: 'waived' },
          meta: { periodId, key, note },
        });
        const final = await this.reload(tx, scope, period);
        const refreshed = await this.refresh(tx, scope, period, final.items);
        return this.toDto(tx, scope, period, final.checklist, refreshed);
      },
    );
  }

  async beforeHardClose(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    const { items } = await this.ensureChecklist(tx, scope, period);
    const refreshed = await this.refresh(tx, scope, period, items);
    const missing = refreshed.filter((item) => itemBlocksHardClose(toState(item)) === 'missing');
    if (missing.length > 0) {
      const keys = missing.map((item) => item.key).join(',');
      throw new GlPeriodError('close_check_missing', `No close check is installed for ${keys}`, {
        keys,
      });
    }
    const open = refreshed.filter((item) => itemBlocksHardClose(toState(item)) === 'open');
    if (open.length > 0) {
      throw new GlPeriodError(
        'close_checklist_open',
        `${open.length} checklist item(s) are not signed`,
        { keys: open.map((item) => item.key).join(',') },
      );
    }
    const failing = refreshed.filter((item) => itemBlocksHardClose(toState(item)) === 'failing');
    if (failing.length > 0) {
      throw new GlPeriodError(
        'period_has_blockers',
        `${failing.length} close check(s) are not done`,
        { keys: failing.map((item) => item.key).join(',') },
      );
    }
  }

  async afterHardClose(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    const [books] = await tx
      .select({ currentGeneration: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    const generation = books?.currentGeneration ?? 0;
    const revisionRows = await tx.execute<{ revision: number }>(sql`
      SELECT (coalesce(max(${periodBalances.revision}), 0) + 1)::int AS revision
      FROM app.period_balances
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND fiscal_period_id = ${period.id}`);
    const revision = revisionRows.rows[0]?.revision ?? 1;
    await tx.execute(sql`
      INSERT INTO app.period_balances (tenant_id, organization_id, fiscal_period_id, gl_account_id, revision, opening_npr, debit_npr, credit_npr, closing_npr)
      SELECT jl.tenant_id, jl.organization_id, ${period.id}, jl.gl_account_id, ${revision},
        coalesce(sum(jl.debit_npr - jl.credit_npr) FILTER (WHERE jl.accounting_date < ${period.startDate}), 0),
        coalesce(sum(jl.debit_npr) FILTER (WHERE jl.accounting_date >= ${period.startDate}), 0),
        coalesce(sum(jl.credit_npr) FILTER (WHERE jl.accounting_date >= ${period.startDate}), 0),
        coalesce(sum(jl.debit_npr - jl.credit_npr), 0)
      FROM app.journal_lines jl
      WHERE jl.tenant_id = ${scope.tenantId} AND jl.organization_id = ${scope.organizationId}
        AND jl.generation = ${generation} AND jl.accounting_date <= ${period.endDate}
      GROUP BY jl.tenant_id, jl.organization_id, jl.gl_account_id`);
    await tx
      .update(periodCloseChecklists)
      .set({ status: 'complete', updatedAt: new Date() })
      .where(
        scoped(scope).where(
          periodCloseChecklists,
          and(
            eq(periodCloseChecklists.fiscalPeriodId, period.id),
            sql`${periodCloseChecklists.status} <> 'complete'`,
          ),
        ),
      );
  }

  async afterReopenApproved(
    tx: DbTransaction,
    scope: TxScope,
    period: FiscalPeriodRow,
  ): Promise<void> {
    await tx
      .update(periodCloseChecklists)
      .set({
        status: 'open',
        version: sql`${periodCloseChecklists.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        scoped(scope).where(
          periodCloseChecklists,
          and(
            eq(periodCloseChecklists.fiscalPeriodId, period.id),
            sql`${periodCloseChecklists.status} <> 'open'`,
          ),
        ),
      );
    await this.years.reopenForPeriod(tx, scope, period);
  }

  private async ensureChecklist(
    tx: DbTransaction,
    scope: TxScope,
    period: FiscalPeriodRow,
  ): Promise<{ checklist: ChecklistRow; items: ItemRow[] }> {
    await tx
      .insert(periodCloseChecklists)
      .values({ ...scope, fiscalPeriodId: period.id })
      .onConflictDoNothing({
        target: [
          periodCloseChecklists.tenantId,
          periodCloseChecklists.organizationId,
          periodCloseChecklists.fiscalPeriodId,
        ],
      });
    const [checklist] = await tx
      .select()
      .from(periodCloseChecklists)
      .where(
        scoped(scope).where(
          periodCloseChecklists,
          eq(periodCloseChecklists.fiscalPeriodId, period.id),
        ),
      );
    if (checklist === undefined) throw new Error('period close checklist was not created');
    await tx
      .insert(periodCloseItems)
      .values(PERIOD_CLOSE_ITEM_KEYS.map((key) => ({ ...scope, checklistId: checklist.id, key })))
      .onConflictDoNothing({
        target: [
          periodCloseItems.tenantId,
          periodCloseItems.organizationId,
          periodCloseItems.checklistId,
          periodCloseItems.key,
        ],
      });
    const items = await this.itemsOf(tx, scope, checklist.id);
    return { checklist, items };
  }

  private async itemsOf(
    tx: DbTransaction,
    scope: TxScope,
    checklistId: string,
  ): Promise<ItemRow[]> {
    const rows = await tx
      .select()
      .from(periodCloseItems)
      .where(scoped(scope).where(periodCloseItems, eq(periodCloseItems.checklistId, checklistId)));
    const order = new Map<PeriodCloseItemKey, number>(
      PERIOD_CLOSE_ITEM_KEYS.map((key, index) => [key, index]),
    );
    return rows.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
  }

  private async reload(
    tx: DbTransaction,
    scope: TxScope,
    period: FiscalPeriodRow,
  ): Promise<{ checklist: ChecklistRow; items: ItemRow[] }> {
    const [checklist] = await tx
      .select()
      .from(periodCloseChecklists)
      .where(
        scoped(scope).where(
          periodCloseChecklists,
          eq(periodCloseChecklists.fiscalPeriodId, period.id),
        ),
      );
    if (checklist === undefined) throw new Error('period close checklist is missing');
    const items = await this.itemsOf(tx, scope, checklist.id);
    return { checklist, items };
  }

  private async refresh(
    tx: DbTransaction,
    scope: TxScope,
    period: FiscalPeriodRow,
    items: readonly ItemRow[],
  ): Promise<RefreshedItem[]> {
    const results = await this.checks.runAll(tx, scope, {
      id: period.id,
      startDate: period.startDate,
      endDate: period.endDate,
    });
    const byKey = new Map(results.map((result) => [result.key, result]));
    const refreshed: RefreshedItem[] = [];
    for (const item of items) {
      const entry = byKey.get(item.key);
      if (entry === undefined) throw new Error(`close check entry for ${item.key} is missing`);
      let row = item;
      if (
        !sameResult(item.checkResult, entry.result) ||
        item.blockerCount !== entry.result.blockers
      ) {
        const [updated] = await tx
          .update(periodCloseItems)
          .set({
            checkResult: entry.result,
            blockerCount: entry.result.blockers,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(periodCloseItems, eq(periodCloseItems.id, item.id)))
          .returning();
        if (updated === undefined) throw new Error('period close item update returned no row');
        row = updated;
      }
      refreshed.push({ ...row, checkInstalled: entry.registered });
    }
    return refreshed;
  }

  private async toDto(
    tx: DbTransaction,
    scope: TxScope,
    period: FiscalPeriodRow,
    checklist: ChecklistRow,
    items: readonly RefreshedItem[],
  ): Promise<CloseChecklistDto> {
    const signerIds = [
      ...new Set(
        items
          .map((item) => item.signedBy)
          .filter((id): id is string => id !== null && id !== undefined),
      ),
    ];
    const names = new Map<string, string | null>();
    if (signerIds.length > 0) {
      const rows = await tx
        .select({ id: users.id, name: users.displayName })
        .from(users)
        .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, signerIds)));
      for (const row of rows) names.set(row.id, row.name);
    }
    const dtos: CloseItemDto[] = items.map((item) => ({
      id: item.id,
      checklistId: item.checklistId,
      key: item.key,
      checkResult: item.checkResult as CloseCheckResult,
      blockerCount: item.blockerCount,
      state: item.state,
      signedBy: item.signedBy,
      signedAt: item.signedAt?.toISOString() ?? null,
      note: item.note,
      version: item.version,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      label: CLOSE_ITEM_LABELS[item.key],
      waivable: isWaivable(item.key),
      checkInstalled: item.checkInstalled,
      signedByName: item.signedBy ? (names.get(item.signedBy) ?? null) : null,
    }));
    return {
      id: checklist.id,
      fiscalPeriodId: checklist.fiscalPeriodId,
      status: checklist.status,
      version: checklist.version,
      createdAt: checklist.createdAt.toISOString(),
      updatedAt: checklist.updatedAt.toISOString(),
      period: fiscalPeriodDto(period, null),
      items: dtos,
      canHardClose: canHardClose(
        period.status,
        items.map((item) => ({
          state: item.state,
          checkResult: item.checkResult as CloseCheckResult,
          checkInstalled: item.checkInstalled,
        })),
      ),
    };
  }

  private async lockPeriod(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<FiscalPeriodRow> {
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)))
      .for('update');
    if (period === undefined) throw notFound();
    return period;
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    if (actor.kind !== 'user') throw forbidden();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }
}

function toState(item: ItemRow & { checkInstalled: boolean }) {
  return {
    state: item.state,
    checkResult: item.checkResult as CloseCheckResult,
    checkInstalled: item.checkInstalled,
  };
}
