import {
  type TrialBalanceDto,
  type TrialBalanceExportBody,
  type TrialBalanceQuery,
} from '@bos/contracts';
import { fiscalPeriods, fiscalYears, glAccounts, journalLines, scoped } from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { kathmanduDay } from '../../invoices/invoice-support';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { readBooks } from '../engine/journal-builder';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { rollUp, type TbSum } from './trial-balance.rules';

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });

@Injectable()
export class TrialBalanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  trialBalance(query: TrialBalanceQuery): Promise<TrialBalanceDto> {
    return this.read(query, false);
  }
  exportTrialBalance(body: TrialBalanceExportBody): Promise<TrialBalanceDto> {
    return this.read(body, true);
  }

  private async read(query: TrialBalanceQuery, auditedExport: boolean): Promise<TrialBalanceDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const books = await readBooks(tx, scope);
        let from: string | null = null;
        let asOf = query.asOf ?? kathmanduDay(new Date());
        if (query.periodId) {
          const [period] = await tx
            .select({ startDate: fiscalPeriods.startDate, endDate: fiscalPeriods.endDate })
            .from(fiscalPeriods)
            .where(and(scoped(scope).where(fiscalPeriods), eq(fiscalPeriods.id, query.periodId)))
            .limit(1);
          if (!period) throw notFound();
          from = period.startDate;
          asOf = period.endDate;
        } else {
          const [year] = await tx
            .select({ startDate: fiscalYears.startDate })
            .from(fiscalYears)
            .where(
              and(
                scoped(scope).where(fiscalYears),
                lte(fiscalYears.startDate, asOf),
                gte(fiscalYears.endDate, asOf),
              ),
            )
            .limit(1);
          from = year?.startDate ?? null;
        }
        const accounts = await tx
          .select({
            id: glAccounts.id,
            code: glAccounts.code,
            name: glAccounts.name,
            type: glAccounts.type,
            parentId: glAccounts.parentId,
            isPostable: glAccounts.isPostable,
          })
          .from(glAccounts)
          .where(scoped(scope).where(glAccounts))
          .orderBy(sql`lower(${glAccounts.code})`, asc(glAccounts.id));
        const sums: TbSum[] =
          books.generation === 0
            ? []
            : await tx
                .select({
                  glAccountId: journalLines.glAccountId,
                  opening: sql<string>`coalesce(sum(case when ${from === null ? sql`false` : sql`${journalLines.accountingDate} < ${from}`} then ${journalLines.debitNpr} - ${journalLines.creditNpr} else 0 end), 0)::text`,
                  d: sql<string>`coalesce(sum(case when ${from === null ? sql`true` : sql`${journalLines.accountingDate} >= ${from}`} then ${journalLines.debitNpr} else 0 end), 0)::text`,
                  c: sql<string>`coalesce(sum(case when ${from === null ? sql`true` : sql`${journalLines.accountingDate} >= ${from}`} then ${journalLines.creditNpr} else 0 end), 0)::text`,
                })
                .from(journalLines)
                .where(
                  and(
                    scoped(scope).where(journalLines),
                    eq(journalLines.generation, books.generation),
                    lte(journalLines.accountingDate, asOf),
                  ),
                )
                .groupBy(journalLines.glAccountId);
        const rows = rollUp(accounts, sums);
        const postableIds = new Set(
          accounts.filter((account) => account.isPostable).map((account) => account.id),
        );
        const postable = rows.filter((row) => postableIds.has(row.account.id));
        const totalDebitNpr = moneyToString(
          postable.reduce((sum, row) => sum.plus(parseMoney(row.debitNpr)), parseMoney('0')),
        );
        const totalCreditNpr = moneyToString(
          postable.reduce((sum, row) => sum.plus(parseMoney(row.creditNpr)), parseMoney('0')),
        );
        const unpostedEvents = await this.poster.unpostedCount(tx, scope);
        const reviewed = (
          await Promise.all(this.examples.sources().map((source) => source.countExample(tx, scope)))
        ).every((count) => count === 0);
        if (auditedExport)
          await this.audit.record(tx, {
            action: 'gl.trial_balance.exported',
            entityType: 'gl_accounts',
            entityId: scope.organizationId,
            meta: { asOf, from: from ?? '' },
          });
        return {
          asOf,
          from,
          state: books.state,
          rows,
          totalDebitNpr,
          totalCreditNpr,
          unpostedEvents,
          reviewed,
        };
      },
      auditedExport ? undefined : READ_ONLY,
    );
  }
}
