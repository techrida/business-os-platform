import { PostingEventV2Schema, type ReasonVersionBody } from '@bos/contracts';
import { fiscalPeriods, glAccounts, journalLines, journals, postingEvents, scoped } from '@bos/db';
import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, lte, max, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { exceptionReason } from './rule-evaluator';
import { JournalBuilder, readBooks } from './journal-builder';
import { PostingLoaderRegistry } from './posting-loader.registry';
import { lockBooks } from './books-lock';
import {
  GlJournalError,
  invalidJournalTransition,
  journalConflict,
} from '../journals/gl-journals.errors';

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });

/** Writes a reversal and rebuilt journal together in the caller's transaction. */
@Injectable()
export class GlRepostService {
  private readonly builder = new JournalBuilder();

  constructor(
    private readonly loaders: PostingLoaderRegistry,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  async repost(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    journalId: string,
    body: ReasonVersionBody,
  ): Promise<{ row: typeof journals.$inferSelect; periodName: string }> {
    await lockBooks(tx, scope, 'share');
    const books = await readBooks(tx, scope);
    const [target] = await tx
      .select()
      .from(journals)
      .where(
        and(
          scoped(scope).where(journals),
          eq(journals.id, journalId),
          eq(journals.generation, books.generation),
        ),
      )
      .limit(1);
    if (!target) throw notFound();
    if (books.state !== 'live')
      throw new GlJournalError(
        'books_not_live',
        'Repost is for open books; rebuild the books while they are in trial',
      );
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'gl-post:' + target.postingEventId}, 0))`,
    );
    const [latest] = await tx
      .select({ revision: max(journals.revision) })
      .from(journals)
      .where(
        and(
          scoped(scope).where(journals),
          eq(journals.postingEventId, target.postingEventId),
          eq(journals.generation, books.generation),
        ),
      );
    if (target.revision !== latest?.revision)
      throw new GlJournalError(
        'journal_not_latest',
        'Only the latest version of a journal can be posted again',
      );
    if (body.expectedVersion !== target.revision)
      throw journalConflict('This journal was changed by someone else; reload it and try again');
    if (target.journalType === 'reversal')
      throw invalidJournalTransition(
        'A reversal journal cannot be posted again; repost the original',
      );
    if (target.journalType === 'closing')
      throw invalidJournalTransition('A year-end journal cannot be posted again');
    const [reversedEvent] = await tx
      .select({ id: postingEvents.id })
      .from(postingEvents)
      .where(
        and(
          scoped(scope).where(postingEvents),
          eq(postingEvents.reversesEventId, target.postingEventId),
        ),
      )
      .limit(1);
    if (reversedEvent)
      throw invalidJournalTransition(
        'This document was reversed, so its journal cannot be posted again',
      );
    const [eventRow] = await tx
      .select()
      .from(postingEvents)
      .where(and(scoped(scope).where(postingEvents), eq(postingEvents.id, target.postingEventId)))
      .limit(1);
    if (!eventRow) throw notFound();
    const row = eventRow;
    const event =
      row.schemaVersion === 2
        ? PostingEventV2Schema.parse(row.payload)
        : await this.loaders.loaderFor(row.event)?.load(tx, scope, row);
    if (!event) throw invalidJournalTransition('The document could not be read');
    const built = await this.builder.build(tx, scope, books, row, event, target.accountingDate);
    if ('nothingToPost' in built)
      throw invalidJournalTransition('Nothing to post: this event moves no ledger amount');
    if (!built.ok)
      throw invalidJournalTransition(exceptionReason(built.code, built.detail), {
        code: built.code,
      });
    const [period] = await tx
      .select({ id: fiscalPeriods.id, name: fiscalPeriods.name, status: fiscalPeriods.status })
      .from(fiscalPeriods)
      .where(
        and(
          scoped(scope).where(fiscalPeriods),
          lte(fiscalPeriods.startDate, target.accountingDate),
          gte(fiscalPeriods.endDate, target.accountingDate),
        ),
      )
      .limit(1)
      .for('share');
    if (!period || period.status !== 'open')
      throw new GlJournalError(
        'journal_period_closed',
        'The period of this journal is closed',
        period ? { periodName: period.name } : undefined,
      );
    const originals = await tx
      .select({ line: journalLines, account: glAccounts })
      .from(journalLines)
      .innerJoin(
        glAccounts,
        and(
          eq(glAccounts.id, journalLines.glAccountId),
          eq(glAccounts.tenantId, journalLines.tenantId),
          eq(glAccounts.organizationId, journalLines.organizationId),
        ),
      )
      .where(
        and(
          scoped(scope).where(journalLines),
          eq(journalLines.journalId, target.id),
          eq(journalLines.generation, books.generation),
        ),
      )
      .orderBy(asc(journalLines.lineNo));
    for (const { account } of originals) {
      if (
        account.status !== 'active' ||
        !account.isPostable ||
        account.effectiveFrom > target.accountingDate ||
        (account.effectiveTo !== null && account.effectiveTo <= target.accountingDate)
      ) {
        throw invalidJournalTransition(
          `Account ${account.code} can no longer take lines; post a manual journal instead`,
          { accountCode: account.code },
        );
      }
    }
    const at = new Date(`${target.accountingDate}T00:00:00+05:45`);
    const first = await this.numbering.issue(tx, 'JV', at);
    const second = await this.numbering.issue(tx, 'JV', at);
    const [reversal] = await tx
      .insert(journals)
      .values({
        ...scope,
        generation: books.generation,
        postingEventId: target.postingEventId,
        revision: target.revision + 1,
        number: first.number,
        seq: first.seq,
        fiscalYear: first.fiscalYear,
        fiscalPeriodId: period.id,
        accountingDate: target.accountingDate,
        documentDate: target.documentDate,
        journalType: 'reversal',
        reversesJournalId: target.id,
        ruleSetId: target.ruleSetId,
        sourceType: target.sourceType,
        sourceId: target.sourceId,
        sourceNumber: target.sourceNumber,
        memo: `Repost: ${body.reason}`,
        totalNpr: target.totalNpr,
        postedBy: actor.id,
      })
      .returning({ id: journals.id });
    if (!reversal) throw new Error('Repost reversal journal was not written');
    await tx.insert(journalLines).values(
      originals.map(({ line }) => ({
        ...scope,
        journalId: reversal.id,
        lineNo: line.lineNo,
        glAccountId: line.glAccountId,
        debitNpr: line.creditNpr,
        creditNpr: line.debitNpr,
        currency: line.currency,
        amount: line.amount,
        fxRate: line.fxRate,
        componentKey: line.componentKey,
        accountingDate: line.accountingDate,
        generation: line.generation,
        customerPartyId: line.customerPartyId,
        vendorPartyId: line.vendorPartyId,
        employeeId: line.employeeId,
        projectId: line.projectId,
        costCenterId: line.costCenterId,
        departmentId: line.departmentId,
        taxCodeId: line.taxCodeId,
        withholdingCodeId: line.withholdingCodeId,
        bankAccountId: line.bankAccountId,
        cashAccountId: line.cashAccountId,
        assetId: line.assetId,
        openItemId: line.openItemId,
        memo: line.memo,
      })),
    );
    const [created] = await tx
      .insert(journals)
      .values({
        ...scope,
        generation: books.generation,
        postingEventId: target.postingEventId,
        revision: target.revision + 2,
        number: second.number,
        seq: second.seq,
        fiscalYear: second.fiscalYear,
        fiscalPeriodId: period.id,
        accountingDate: target.accountingDate,
        documentDate: event.documentDate,
        journalType: built.journalType,
        reversesJournalId: built.reversesJournalId,
        ruleSetId: built.ruleSetId,
        sourceType: target.sourceType,
        sourceId: target.sourceId,
        sourceNumber: event.documentNumber ?? target.sourceNumber,
        memo: `Repost: ${body.reason}`,
        totalNpr: built.totalNpr,
        postedBy: actor.id,
      })
      .returning();
    if (!created) throw new Error('Repost replacement journal was not written');
    await tx.insert(journalLines).values(
      built.lines.map((line, i) => ({
        ...scope,
        journalId: created.id,
        lineNo: i + 1,
        glAccountId: line.glAccountId,
        debitNpr: line.side === 'debit' ? line.amountNpr : '0',
        creditNpr: line.side === 'credit' ? line.amountNpr : '0',
        currency: line.currency ?? event.currency,
        amount: line.amount,
        fxRate: line.fxRate ?? event.fxRate,
        componentKey: line.componentKey,
        accountingDate: target.accountingDate,
        generation: books.generation,
        ...line.dims,
        memo: line.memo,
      })),
    );
    await this.audit.record(tx, {
      action: 'gl.journal.reposted',
      entityType: 'journals',
      entityId: target.id,
      meta: { reason: body.reason, reversalJournalId: reversal.id, newJournalId: created.id },
    });
    return { row: created, periodName: period.name };
  }
}
