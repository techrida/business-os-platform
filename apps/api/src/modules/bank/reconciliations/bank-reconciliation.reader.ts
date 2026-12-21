import type {
  BankReconciliationBookLineDto,
  BankReconciliationDetailDto,
  BankStatementLineDto,
} from '@bos/contracts';
import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  bankStatementLines,
  companyBankAccounts,
  glAccountLinks,
  glBooks,
  journalLines,
  journals,
  payoutBatches,
  payouts,
  scoped,
  users,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte, ne, notExists, sql } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import {
  bookLineDto,
  bookSigned,
  reconciliationDifference,
  reconciliationDto,
  statementSigned,
  type BankReconciliationRow,
  type BankReconciliationSnapshot,
  type SignedBookLine,
  type SignedStatementLine,
} from './bank-reconciliation.rules';
import { suggestMatches } from './match-suggester';

export interface OpenLines {
  statement: (SignedStatementLine & { lineNo: number })[];
  book: SignedBookLine[];
  groups: { id: string; statementLineIds: string[]; journalLineIds: string[] }[];
  matchedStatementIds: Set<string>;
  matchedJournalIds: Set<string>;
}

interface AccountRow {
  id: string;
  name: string;
  currency: string;
  isPayrollAccount: boolean;
  status: 'active' | 'retired';
  glAccountId: string | null;
}

interface DisplayBookLine {
  dto: BankReconciliationBookLineDto;
  suggestion: {
    journalLineId: string;
    date: string;
    signed: string;
    sourceNumber: string | null;
    memo: string | null;
  };
}

@Injectable()
export class BankReconciliationReader {
  async account(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string,
  ): Promise<AccountRow | undefined> {
    const [row] = await tx
      .select({
        id: companyBankAccounts.id,
        name: companyBankAccounts.name,
        currency: companyBankAccounts.currency,
        isPayrollAccount: companyBankAccounts.isPayrollAccount,
        status: companyBankAccounts.status,
        glAccountId: glAccountLinks.glAccountId,
      })
      .from(companyBankAccounts)
      .leftJoin(
        glAccountLinks,
        and(
          eq(glAccountLinks.tenantId, companyBankAccounts.tenantId),
          eq(glAccountLinks.organizationId, companyBankAccounts.organizationId),
          eq(glAccountLinks.ownerType, 'company_bank_account'),
          eq(glAccountLinks.ownerId, companyBankAccounts.id),
          eq(glAccountLinks.purpose, 'bank'),
        ),
      )
      .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, bankAccountId)))
      .limit(1);
    return row;
  }

  async bookBalance(
    tx: DbTransaction,
    scope: TxScope,
    glAccountId: string | null,
    currency: string,
    asOfDate: string,
  ): Promise<string> {
    if (glAccountId === null) return '0.00';
    const generation = await this.currentGeneration(tx, scope);
    const [row] = await tx
      .select({
        total: sql<string>`coalesce(sum(case when ${journalLines.debitNpr} > 0 then ${journalLines.amount} else -${journalLines.amount} end), 0)::text`,
      })
      .from(journalLines)
      .where(
        scoped(scope).where(
          journalLines,
          and(
            eq(journalLines.glAccountId, glAccountId),
            eq(journalLines.generation, generation),
            eq(journalLines.currency, currency),
            lte(journalLines.accountingDate, asOfDate),
          ),
        ),
      );
    return new Dec(row?.total ?? '0').toFixed(2);
  }

  async startDate(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ startDate: sql<string | null>`min(${bankStatementLines.txnDate})::text` })
      .from(bankStatementLines)
      .where(
        scoped(scope).where(
          bankStatementLines,
          eq(bankStatementLines.bankAccountId, bankAccountId),
        ),
      );
    return row?.startDate ?? null;
  }

  async openLines(
    tx: DbTransaction,
    scope: TxScope,
    rec: BankReconciliationRow,
    glAccountId: string | null,
    currency: string,
  ): Promise<OpenLines> {
    const otherStatementMatch = tx
      .select({ id: bankMatchItems.id })
      .from(bankMatchItems)
      .innerJoin(
        bankMatchGroups,
        and(
          eq(bankMatchGroups.tenantId, bankMatchItems.tenantId),
          eq(bankMatchGroups.organizationId, bankMatchItems.organizationId),
          eq(bankMatchGroups.id, bankMatchItems.groupId),
        ),
      )
      .innerJoin(
        bankReconciliations,
        and(
          eq(bankReconciliations.tenantId, bankMatchGroups.tenantId),
          eq(bankReconciliations.organizationId, bankMatchGroups.organizationId),
          eq(bankReconciliations.id, bankMatchGroups.reconciliationId),
        ),
      )
      .where(
        and(
          eq(bankMatchItems.tenantId, scope.tenantId),
          eq(bankMatchItems.organizationId, scope.organizationId),
          eq(bankMatchItems.statementLineId, bankStatementLines.id),
          eq(bankMatchGroups.status, 'matched'),
          eq(bankReconciliations.bankAccountId, rec.bankAccountId),
          ne(bankReconciliations.id, rec.id),
        ),
      );
    const statementRows = await tx
      .select({
        id: bankStatementLines.id,
        txnDate: bankStatementLines.txnDate,
        lineNo: bankStatementLines.lineNo,
        debit: bankStatementLines.debit,
        credit: bankStatementLines.credit,
        reference: bankStatementLines.reference,
        description: bankStatementLines.description,
        matchState: bankStatementLines.matchState,
      })
      .from(bankStatementLines)
      .where(
        and(
          scoped(scope).where(
            bankStatementLines,
            and(
              eq(bankStatementLines.bankAccountId, rec.bankAccountId),
              lte(bankStatementLines.txnDate, rec.asOfDate),
            ),
          ),
          notExists(otherStatementMatch),
        ),
      )
      .orderBy(
        asc(bankStatementLines.txnDate),
        asc(bankStatementLines.lineNo),
        asc(bankStatementLines.id),
      );

    let bookRows: SignedBookLine[] = [];
    if (glAccountId !== null) {
      const generation = await this.currentGeneration(tx, scope);
      const startDate = await this.startDate(tx, scope, rec.bankAccountId);
      const otherJournalMatch = tx
        .select({ id: bankMatchItems.id })
        .from(bankMatchItems)
        .innerJoin(
          bankMatchGroups,
          and(
            eq(bankMatchGroups.tenantId, bankMatchItems.tenantId),
            eq(bankMatchGroups.organizationId, bankMatchItems.organizationId),
            eq(bankMatchGroups.id, bankMatchItems.groupId),
          ),
        )
        .innerJoin(
          bankReconciliations,
          and(
            eq(bankReconciliations.tenantId, bankMatchGroups.tenantId),
            eq(bankReconciliations.organizationId, bankMatchGroups.organizationId),
            eq(bankReconciliations.id, bankMatchGroups.reconciliationId),
          ),
        )
        .where(
          and(
            eq(bankMatchItems.tenantId, scope.tenantId),
            eq(bankMatchItems.organizationId, scope.organizationId),
            eq(bankMatchItems.journalLineId, journalLines.id),
            eq(bankMatchGroups.status, 'matched'),
            eq(bankReconciliations.bankAccountId, rec.bankAccountId),
            ne(bankReconciliations.id, rec.id),
          ),
        );
      bookRows = await tx
        .select({
          journalLineId: journalLines.id,
          date: journalLines.accountingDate,
          debitNpr: journalLines.debitNpr,
          amount: journalLines.amount,
          sourceType: journals.sourceType,
          sourceNumber: journals.sourceNumber,
          memo: sql<string | null>`coalesce(${journalLines.memo}, ${journals.memo})`,
        })
        .from(journalLines)
        .innerJoin(
          journals,
          and(
            eq(journals.tenantId, journalLines.tenantId),
            eq(journals.organizationId, journalLines.organizationId),
            eq(journals.id, journalLines.journalId),
          ),
        )
        .where(
          and(
            scoped(scope).where(
              journalLines,
              and(
                eq(journalLines.glAccountId, glAccountId),
                eq(journalLines.generation, generation),
                eq(journalLines.currency, currency),
                lte(journalLines.accountingDate, rec.asOfDate),
                ...(startDate === null ? [] : [gte(journalLines.accountingDate, startDate)]),
              ),
            ),
            notExists(otherJournalMatch),
          ),
        )
        .orderBy(asc(journalLines.accountingDate), asc(journalLines.id));
    }

    const groupRows = await tx
      .select({
        groupId: bankMatchGroups.id,
        groupCreatedAt: bankMatchGroups.createdAt,
        itemId: bankMatchItems.id,
        itemCreatedAt: bankMatchItems.createdAt,
        statementLineId: bankMatchItems.statementLineId,
        journalLineId: bankMatchItems.journalLineId,
      })
      .from(bankMatchGroups)
      .leftJoin(
        bankMatchItems,
        and(
          eq(bankMatchItems.tenantId, bankMatchGroups.tenantId),
          eq(bankMatchItems.organizationId, bankMatchGroups.organizationId),
          eq(bankMatchItems.groupId, bankMatchGroups.id),
        ),
      )
      .where(
        scoped(scope).where(
          bankMatchGroups,
          and(eq(bankMatchGroups.reconciliationId, rec.id), eq(bankMatchGroups.status, 'matched')),
        ),
      )
      .orderBy(
        asc(bankMatchGroups.createdAt),
        asc(bankMatchGroups.id),
        asc(bankMatchItems.createdAt),
        asc(bankMatchItems.id),
      );
    const groups: OpenLines['groups'] = [];
    const groupById = new Map<string, OpenLines['groups'][number]>();
    const matchedStatementIds = new Set<string>();
    const matchedJournalIds = new Set<string>();
    for (const row of groupRows) {
      let group = groupById.get(row.groupId);
      if (group === undefined) {
        group = { id: row.groupId, statementLineIds: [], journalLineIds: [] };
        groupById.set(row.groupId, group);
        groups.push(group);
      }
      if (row.statementLineId !== null) {
        group.statementLineIds.push(row.statementLineId);
        matchedStatementIds.add(row.statementLineId);
      }
      if (row.journalLineId !== null) {
        group.journalLineIds.push(row.journalLineId);
        matchedJournalIds.add(row.journalLineId);
      }
    }

    return {
      statement: statementRows,
      book: bookRows,
      groups,
      matchedStatementIds,
      matchedJournalIds,
    };
  }

  async salaryBatches(
    tx: DbTransaction,
    scope: TxScope,
    journalLineIds: readonly string[],
  ): Promise<Map<string, { batchId: string; number: string }>> {
    if (journalLineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        journalLineId: journalLines.id,
        batchId: payoutBatches.id,
        number: payoutBatches.number,
      })
      .from(journalLines)
      .innerJoin(
        journals,
        and(
          eq(journals.tenantId, journalLines.tenantId),
          eq(journals.organizationId, journalLines.organizationId),
          eq(journals.id, journalLines.journalId),
        ),
      )
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, journals.tenantId),
          eq(payouts.organizationId, journals.organizationId),
          eq(payouts.id, journals.sourceId),
        ),
      )
      .innerJoin(
        payoutBatches,
        and(
          eq(payoutBatches.tenantId, payouts.tenantId),
          eq(payoutBatches.organizationId, payouts.organizationId),
          eq(payoutBatches.id, payouts.batchId),
          eq(payoutBatches.containsSalary, true),
        ),
      )
      .where(scoped(scope).where(journalLines, inArray(journalLines.id, [...journalLineIds])));
    return new Map(
      rows.map((row) => [row.journalLineId, { batchId: row.batchId, number: row.number }]),
    );
  }

  async difference(
    tx: DbTransaction,
    scope: TxScope,
    rec: BankReconciliationRow,
  ): Promise<{
    difference: string;
    bookBalance: string;
    open: OpenLines;
    account: NonNullable<Awaited<ReturnType<BankReconciliationReader['account']>>>;
  }> {
    const account = await this.account(tx, scope, rec.bankAccountId);
    if (account === undefined) throw new Error('Reconciliation account is missing');
    const bookBalance = await this.bookBalance(
      tx,
      scope,
      account.glAccountId,
      account.currency,
      rec.asOfDate,
    );
    const open = await this.openLines(tx, scope, rec, account.glAccountId, account.currency);
    const timingStatement = open.statement.filter((line) => !open.matchedStatementIds.has(line.id));
    const timingBook = open.book.filter((line) => !open.matchedJournalIds.has(line.journalLineId));
    return {
      difference: reconciliationDifference({
        statementBalance: rec.statementBalance,
        bookBalance,
        timingStatement,
        timingBook,
      }),
      bookBalance,
      open,
      account,
    };
  }

  async detail(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    rec: BankReconciliationRow,
  ): Promise<BankReconciliationDetailDto> {
    const account = await this.account(tx, scope, rec.bankAccountId);
    if (account === undefined) throw new Error('Reconciliation account is missing');

    let difference: string;
    let statementIds: string[];
    let bookLines: SignedBookLine[];
    let groups: OpenLines['groups'];
    let matchedStatementIds: Set<string>;
    let matchedJournalIds: Set<string>;
    if (rec.status === 'approved' && rec.snapshot !== null) {
      const snapshot = rec.snapshot as unknown as BankReconciliationSnapshot;
      groups = snapshot.groups;
      statementIds = unique([
        ...snapshot.timingStatementLineIds,
        ...snapshot.groups.flatMap((group) => group.statementLineIds),
      ]);
      const snapshotBookIds = unique([
        ...snapshot.timingJournalLineIds,
        ...snapshot.groups.flatMap((group) => group.journalLineIds),
      ]);
      bookLines = await this.bookLinesByIds(tx, scope, snapshotBookIds);
      matchedStatementIds = new Set(groups.flatMap((group) => group.statementLineIds));
      matchedJournalIds = new Set(groups.flatMap((group) => group.journalLineIds));
      difference = snapshot.difference;
    } else {
      const current = await this.difference(tx, scope, rec);
      groups = current.open.groups;
      statementIds = current.open.statement.map((line) => line.id);
      bookLines = current.open.book;
      matchedStatementIds = current.open.matchedStatementIds;
      matchedJournalIds = current.open.matchedJournalIds;
      difference = current.difference;
    }

    const statementLines = await this.statementLinesByIds(tx, scope, statementIds);
    const canReadPayroll = can(principal, 'payroll.payout.read').allowed;
    const batches = canReadPayroll
      ? new Map<string, { batchId: string; number: string }>()
      : await this.salaryBatches(
          tx,
          scope,
          bookLines.map((line) => line.journalLineId),
        );
    const displayed = this.displayBookLines(bookLines, matchedJournalIds, batches);
    const rewrittenGroups = groups.map((group) => ({
      ...group,
      journalLineIds: unique(
        group.journalLineIds.map((id) => displayed.representativeIds.get(id) ?? id),
      ),
    }));
    const [preparedBy] = await tx
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, rec.preparedBy)))
      .limit(1);
    const suggestions =
      rec.status !== 'in_progress'
        ? []
        : suggestMatches(
            statementLines
              .filter((line) => line.matchState !== 'excluded' && !matchedStatementIds.has(line.id))
              .map((line) => ({
                id: line.id,
                txnDate: line.txnDate,
                lineNo: line.lineNo,
                signed: statementSigned(line).toFixed(2),
                reference: line.reference,
                description: line.description,
              })),
            displayed.lines.filter((line) => !line.dto.matched).map((line) => line.suggestion),
          );
    return {
      ...reconciliationDto(rec, {
        bankAccountName: account.name,
        preparedByName: preparedBy?.displayName ?? preparedBy?.email ?? 'Unknown person',
        difference,
      }),
      statementLines,
      bookLines: displayed.lines.map((line) => line.dto),
      groups: rewrittenGroups,
      suggestions,
    };
  }

  private async currentGeneration(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [book] = await tx
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks))
      .limit(1);
    return book?.generation ?? 0;
  }

  private async statementLinesByIds(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<BankStatementLineDto[]> {
    if (ids.length === 0) return [];
    const rows = await tx
      .select()
      .from(bankStatementLines)
      .where(scoped(scope).where(bankStatementLines, inArray(bankStatementLines.id, [...ids])))
      .orderBy(
        asc(bankStatementLines.txnDate),
        asc(bankStatementLines.lineNo),
        asc(bankStatementLines.id),
      );
    return rows.map((row) => ({
      id: row.id,
      statementId: row.statementId,
      bankAccountId: row.bankAccountId,
      lineNo: row.lineNo,
      txnDate: row.txnDate,
      valueDate: row.valueDate,
      description: row.description,
      reference: row.reference,
      debit: row.debit,
      credit: row.credit,
      balance: row.balance,
      dedupeHash: row.dedupeHash,
      matchState: row.matchState,
      excludedReason: row.excludedReason,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  private async bookLinesByIds(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<SignedBookLine[]> {
    if (ids.length === 0) return [];
    return tx
      .select({
        journalLineId: journalLines.id,
        date: journalLines.accountingDate,
        debitNpr: journalLines.debitNpr,
        amount: journalLines.amount,
        sourceType: journals.sourceType,
        sourceNumber: journals.sourceNumber,
        memo: sql<string | null>`coalesce(${journalLines.memo}, ${journals.memo})`,
      })
      .from(journalLines)
      .innerJoin(
        journals,
        and(
          eq(journals.tenantId, journalLines.tenantId),
          eq(journals.organizationId, journalLines.organizationId),
          eq(journals.id, journalLines.journalId),
        ),
      )
      .where(scoped(scope).where(journalLines, inArray(journalLines.id, [...ids])))
      .orderBy(asc(journalLines.accountingDate), asc(journalLines.id));
  }

  private displayBookLines(
    bookLines: readonly SignedBookLine[],
    matchedIds: ReadonlySet<string>,
    batches: ReadonlyMap<string, { batchId: string; number: string }>,
  ): { lines: DisplayBookLine[]; representativeIds: Map<string, string> } {
    const byBatch = new Map<string, { number: string; lines: SignedBookLine[] }>();
    for (const line of bookLines) {
      const batch = batches.get(line.journalLineId);
      if (batch === undefined) continue;
      const group = byBatch.get(batch.batchId) ?? { number: batch.number, lines: [] };
      group.lines.push(line);
      byBatch.set(batch.batchId, group);
    }

    const lines: DisplayBookLine[] = [];
    const representativeIds = new Map<string, string>();
    const emittedBatches = new Set<string>();
    for (const line of bookLines) {
      const batch = batches.get(line.journalLineId);
      if (batch === undefined) {
        representativeIds.set(line.journalLineId, line.journalLineId);
        const signed = bookSigned(line).toFixed(2);
        const matched = matchedIds.has(line.journalLineId);
        lines.push({
          dto: bookLineDto(line, matched),
          suggestion: {
            journalLineId: line.journalLineId,
            date: line.date,
            signed,
            sourceNumber: line.sourceNumber,
            memo: line.memo,
          },
        });
        continue;
      }
      if (emittedBatches.has(batch.batchId)) continue;
      emittedBatches.add(batch.batchId);
      const batchLines = byBatch.get(batch.batchId)!.lines;
      const representativeId = batchLines.map((item) => item.journalLineId).sort()[0]!;
      for (const item of batchLines) representativeIds.set(item.journalLineId, representativeId);
      const earliestDate = batchLines.map((item) => item.date).sort()[0]!;
      const signedTotal = batchLines.reduce((sum, item) => sum.plus(bookSigned(item)), new Dec(0));
      const signed = signedTotal.toFixed(2);
      const matched = batchLines.every((item) => matchedIds.has(item.journalLineId));
      const money = signedTotal.abs().toFixed(2);
      lines.push({
        dto: {
          journalLineId: representativeId,
          date: earliestDate,
          sourceType: 'payout_batch',
          sourceNumber: batch.number,
          memo: 'Salary batch',
          moneyIn: signedTotal.gt(0) ? money : '0.00',
          moneyOut: signedTotal.lt(0) ? money : '0.00',
          matched,
        },
        suggestion: {
          journalLineId: representativeId,
          date: earliestDate,
          signed,
          sourceNumber: batch.number,
          memo: 'Salary batch',
        },
      });
    }
    return { lines, representativeIds };
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
