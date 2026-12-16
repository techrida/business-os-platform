import { type FiscalYearDto, type VersionBody, YEAR_CLOSE_EVENT_TYPES } from '@bos/contracts';
import {
  fiscalPeriods,
  fiscalYearCloses,
  fiscalYears,
  glAccountRoles,
  glBooks,
  postingEvents,
  scoped,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { type Actor, withTx, type TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { kathmanduDay } from '../../invoices/invoice-support';
import { LedgerService } from '../../ledger/ledger.service';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseError } from './gl-close.errors';
import { yearCloseComponents } from './gl-close.rules';

type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;

const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

@Injectable()
export class GlYearCloseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlCloseCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly periods: GlPeriodsService,
  ) {}

  close(yearId: string, body: VersionBody, idemKey: string): Promise<FiscalYearDto> {
    return this.command(
      'gl_fiscal_year.close',
      idemKey,
      yearId,
      body,
      200,
      async (tx, scope, actor) => {
        const [year] = await tx
          .select()
          .from(fiscalYears)
          .where(scoped(scope).where(fiscalYears, eq(fiscalYears.id, yearId)))
          .for('update');
        if (year === undefined) {
          throw new NotFoundException({ code: 'not_found', message: 'Fiscal year not found' });
        }
        if (year.version !== body.expectedVersion) {
          throw new ConflictException({
            code: 'conflict',
            message: 'This fiscal year changed since you opened it',
          });
        }
        if (year.status === 'closed') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: `Fiscal year ${year.label} is already closed`,
          });
        }
        const openMonths = await tx
          .select({ name: fiscalPeriods.name })
          .from(fiscalPeriods)
          .where(
            scoped(scope).where(
              fiscalPeriods,
              and(
                eq(fiscalPeriods.fiscalYearId, year.id),
                sql`${fiscalPeriods.status} <> 'hard_closed'`,
              ),
            ),
          )
          .orderBy(asc(fiscalPeriods.periodNo));
        if (openMonths.length > 0) {
          throw new GlCloseError(
            'fiscal_year_periods_open',
            `Hard close every month of ${year.label} first`,
            { periods: openMonths.map((month) => month.name).join(',') },
          );
        }

        const [books] = await tx
          .select({ currentGeneration: glBooks.currentGeneration })
          .from(glBooks)
          .where(scoped(scope).where(glBooks));
        const generation = books?.currentGeneration ?? 0;
        const balanceRows = await tx.execute<{ gl_account_id: string; net: string }>(sql`
        SELECT jl.gl_account_id, sum(jl.debit_npr - jl.credit_npr)::text AS net
        FROM app.journal_lines jl
        JOIN app.journals j ON j.tenant_id = jl.tenant_id AND j.organization_id = jl.organization_id
          AND j.id = jl.journal_id
        JOIN app.gl_accounts a ON a.tenant_id = jl.tenant_id AND a.organization_id = jl.organization_id
          AND a.id = jl.gl_account_id
        WHERE jl.tenant_id = ${scope.tenantId} AND jl.organization_id = ${scope.organizationId}
          AND jl.generation = ${generation}
          AND jl.accounting_date BETWEEN ${year.startDate} AND ${year.endDate}
          AND a.type IN ('income', 'expense')
          AND j.journal_type <> 'closing'
        GROUP BY jl.gl_account_id`);
        const components = yearCloseComponents(
          balanceRows.rows.map((row) => ({ glAccountId: row.gl_account_id, netNpr: row.net })),
        );
        if (components.length > 0) {
          const [role] = await tx
            .select({ glAccountId: glAccountRoles.glAccountId })
            .from(glAccountRoles)
            .where(
              scoped(scope).where(
                glAccountRoles,
                and(
                  eq(glAccountRoles.roleKey, 'retained_earnings'),
                  sql`${glAccountRoles.effectiveFrom} <= ${year.endDate}`,
                ),
              ),
            )
            .orderBy(desc(glAccountRoles.effectiveFrom))
            .limit(1);
          if (role === undefined) {
            throw new GlCloseError(
              'retained_earnings_role_missing',
              'Choose a retained earnings account in the chart of accounts first',
            );
          }
        }

        const revisionRows = await tx.execute<{ revision: number }>(sql`
        SELECT (coalesce(max(${fiscalYearCloses.revision}), 0) + 1)::int AS revision
        FROM app.fiscal_year_closes
        WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
          AND fiscal_year_id = ${year.id}`);
        const revision = revisionRows.rows[0]?.revision ?? 1;
        const [close] = await tx
          .insert(fiscalYearCloses)
          .values({
            ...scope,
            fiscalYearId: year.id,
            revision,
            closedBy: actor.id,
          })
          .returning();
        if (close === undefined) throw new Error('fiscal year close insert returned no row');

        if (components.length > 0) {
          await this.ledger.recordPosting(tx, scope, actor, {
            eventType: 'finance.year.closed',
            sourceType: 'fiscal_year_close',
            sourceId: close.id,
            accountingDate: year.endDate,
            documentDate: year.endDate,
            documentNumber: `Year close ${year.label}`,
            currency: 'NPR',
            fxRate: '1',
            components,
          });
        }

        const now = new Date();
        await tx
          .update(fiscalYears)
          .set({
            status: 'closed',
            closedAt: now,
            closedBy: actor.id,
            closingJournalId: null,
            version: sql`${fiscalYears.version} + 1`,
            updatedAt: now,
          })
          .where(scoped(scope).where(fiscalYears, eq(fiscalYears.id, year.id)));
        await this.audit.record(tx, {
          action: 'gl.fiscal_year.closed',
          entityType: 'fiscal_years',
          entityId: year.id,
          before: { status: 'open' },
          after: { status: 'closed' },
          meta: { revision: String(revision), components: String(components.length) },
        });
        return year.id;
      },
    ).then(async (id) => {
      const found = (await this.periods.listYears()).find((year) => year.id === id);
      if (found === undefined) throw new Error('closed year not listed');
      return found;
    });
  }

  async reopenForPeriod(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    const [year] = await tx
      .select()
      .from(fiscalYears)
      .where(scoped(scope).where(fiscalYears, eq(fiscalYears.id, period.fiscalYearId)))
      .for('update');
    if (year === undefined || year.status !== 'closed') return;
    const [close] = await tx
      .select()
      .from(fiscalYearCloses)
      .where(
        scoped(scope).where(
          fiscalYearCloses,
          and(eq(fiscalYearCloses.fiscalYearId, year.id), isNull(fiscalYearCloses.reopenedAt)),
        ),
      )
      .orderBy(desc(fiscalYearCloses.revision))
      .limit(1);
    if (close === undefined) return;
    const now = new Date();
    await tx
      .update(fiscalYearCloses)
      .set({ reopenedAt: now, reopenRequestId: period.reopenRequestId, updatedAt: now })
      .where(scoped(scope).where(fiscalYearCloses, eq(fiscalYearCloses.id, close.id)));
    const [closedEvent] = await tx
      .select({ id: postingEvents.id })
      .from(postingEvents)
      .where(
        scoped(scope).where(
          postingEvents,
          and(
            eq(postingEvents.sourceType, 'fiscal_year_close'),
            eq(postingEvents.sourceId, close.id),
            eq(postingEvents.event, YEAR_CLOSE_EVENT_TYPES[0]),
          ),
        ),
      )
      .limit(1);
    if (closedEvent !== undefined) {
      const ctx = await readTxContext(tx);
      const actor: Actor = {
        kind: ctx.actorKind as Actor['kind'],
        id: ctx.actorId,
        correlationId: `fiscal-year-reopen:${close.id}`,
      };
      await this.ledger.recordPosting(tx, scope, actor, {
        eventType: 'finance.year.reopened',
        sourceType: 'fiscal_year_close',
        sourceId: close.id,
        accountingDate: year.endDate,
        documentDate: kathmanduDay(new Date()),
        documentNumber: `Year reopen ${year.label}`,
        currency: 'NPR',
        fxRate: '1',
        components: [],
        reverses: {
          sourceType: 'fiscal_year_close',
          sourceId: close.id,
          eventType: 'finance.year.closed',
        },
      });
    }
    await tx
      .update(fiscalYears)
      .set({
        status: 'open',
        closedAt: null,
        closedBy: null,
        closingJournalId: null,
        version: sql`${fiscalYears.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(fiscalYears, eq(fiscalYears.id, year.id)));
    await this.audit.record(tx, {
      action: 'gl.fiscal_year.reopened',
      entityType: 'fiscal_years',
      entityId: year.id,
      meta: { periodId: period.id, requestId: period.reopenRequestId ?? '' },
    });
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
