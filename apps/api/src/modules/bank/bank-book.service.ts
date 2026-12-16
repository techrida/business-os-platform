import type {
  BankAccountSummaryDto,
  BankBookDto,
  BankBookQuery,
  MarkPayrollAccountBody,
} from '@bos/contracts';
import {
  cashAccounts,
  companyBankAccounts,
  glAccountLinks,
  glBooks,
  journalLines,
  journals,
  scoped,
} from '@bos/db';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, count, eq, gte, lt, lte, sql } from 'drizzle-orm';
import Decimal from 'decimal.js';

import type { TxScope, DbTransaction } from '../../platform/db/tx';
import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { hiddenBankAccountIds, mayReadPayroll } from './bank-access';
import { BankCaller } from './bank.caller';
import { money2, userIdOf, type AccountRef } from './bank.rules';
import { lastReconciledOn, reconciledJournalLineIds } from './reconciliations/reconciled-source';

@Injectable()
export class BankBookService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankCaller,
    private readonly audit: AuditService,
  ) {}

  async accounts(): Promise<BankAccountSummaryDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const hidden = await hiddenBankAccountIds(tx, scope, principal);
        const hiddenSet = new Set(hidden);
        const bankRows = await tx
          .select({ id: companyBankAccounts.id, name: companyBankAccounts.name })
          .from(companyBankAccounts)
          .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.status, 'active')))
          .orderBy(asc(sql`lower(${companyBankAccounts.name})`), asc(companyBankAccounts.id));
        const cashRows = await tx
          .select({ id: cashAccounts.id, name: cashAccounts.name })
          .from(cashAccounts)
          .where(scoped(scope).where(cashAccounts, eq(cashAccounts.status, 'active')))
          .orderBy(asc(sql`lower(${cashAccounts.name})`), asc(cashAccounts.id));
        const visibleBankRows = bankRows.filter((row) => !hiddenSet.has(row.id));
        const lastDates = await lastReconciledOn(
          tx,
          scope,
          visibleBankRows.map((row) => row.id),
        );
        const banks = await Promise.all(
          visibleBankRows.map((row) =>
            this.summaryOf(tx, scope, { kind: 'bank', id: row.id }, lastDates),
          ),
        );
        const cash = await Promise.all(
          cashRows.map((row) => this.summaryOf(tx, scope, { kind: 'cash', id: row.id })),
        );
        return [...banks, ...cash].filter((row): row is BankAccountSummaryDto => row !== undefined);
      },
      READ_ONLY,
    );
  }

  async book(id: string, query: BankBookQuery): Promise<{ book: BankBookDto; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (query.from > query.to) {
          throw new BadRequestException({
            code: 'bad_request',
            message: 'The start date is after the end date',
          });
        }
        const account: AccountRef = { kind: query.kind, id };
        const summary = await this.summaryOf(tx, scope, account);
        if (
          summary === undefined ||
          (query.kind === 'bank' && summary.isPayrollAccount && !mayReadPayroll(principal))
        ) {
          throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
        }
        const linked = await this.linkedGlAccountId(tx, scope, account);
        const generation = await this.generation(tx, scope);
        if (linked === null || generation === 0) {
          return {
            book: { account: summary, opening: '0.00', closing: '0.00', lines: [] },
            total: 0,
          };
        }

        const common = and(
          scoped(scope).where(journalLines),
          eq(journalLines.generation, generation),
          eq(journalLines.glAccountId, linked),
        );
        const [openingRow] = await tx
          .select({
            amount: sql<string>`coalesce(sum(case when ${journalLines.debitNpr} > 0 then ${journalLines.amount} else -${journalLines.amount} end), 0)::text`,
          })
          .from(journalLines)
          .where(and(common, lt(journalLines.accountingDate, query.from)));
        const opening = money2(openingRow?.amount ?? '0');
        const rows = await tx
          .select({
            id: journalLines.id,
            journalId: journalLines.journalId,
            date: journalLines.accountingDate,
            debitNpr: journalLines.debitNpr,
            amount: journalLines.amount,
            lineMemo: journalLines.memo,
            sourceType: journals.sourceType,
            sourceNumber: journals.sourceNumber,
            journalMemo: journals.memo,
          })
          .from(journalLines)
          .innerJoin(
            journals,
            and(
              eq(journalLines.tenantId, journals.tenantId),
              eq(journalLines.organizationId, journals.organizationId),
              eq(journalLines.journalId, journals.id),
            ),
          )
          .where(
            and(
              common,
              gte(journalLines.accountingDate, query.from),
              lte(journalLines.accountingDate, query.to),
            ),
          )
          .orderBy(
            asc(journalLines.accountingDate),
            asc(journals.createdAt),
            asc(journalLines.lineNo),
            asc(journalLines.id),
          );
        const balances = this.runningLines(opening, rows);
        const closing = balances.at(-1)?.balance ?? opening;
        const pageRows = rows.slice(query.offset, query.offset + query.limit);
        const pageBalances = balances.slice(query.offset, query.offset + query.limit);
        const reconciledLineIds = await reconciledJournalLineIds(
          tx,
          scope,
          pageRows.map((row) => row.id),
        );
        const lines = pageRows.map((row, index) => ({
          journalLineId: row.id,
          journalId: row.journalId,
          date: row.date,
          sourceType: row.sourceType,
          sourceNumber: row.sourceNumber,
          memo: row.lineMemo ?? row.journalMemo,
          ...pageBalances[index]!,
          reconciled: reconciledLineIds.has(row.id),
        }));
        const countRows = await tx
          .select({ total: count() })
          .from(journalLines)
          .where(
            and(
              common,
              gte(journalLines.accountingDate, query.from),
              lte(journalLines.accountingDate, query.to),
            ),
          );
        const total = countRows[0]?.total ?? 0;
        return {
          book: {
            account: summary,
            opening,
            closing,
            lines,
          },
          total,
        };
      },
      READ_ONLY,
    );
  }

  markPayroll(
    id: string,
    body: MarkPayrollAccountBody,
    key: string,
  ): Promise<BankAccountSummaryDto> {
    const { scope, actor, principal } = this.caller.current();
    if (!mayReadPayroll(principal)) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Only a holder of the payroll permission can change this mark',
        reason: 'no_permission',
      });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'bank.payroll_mark',
          key,
          body: { id, body, organizationId: scope.organizationId },
        },
        async () => {
          const [before] = await tx
            .select()
            .from(companyBankAccounts)
            .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, id)))
            .for('update');
          if (!before)
            throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
          if (before.isPayrollAccount === body.isPayrollAccount) {
            const account = await this.summaryOf(tx, scope, { kind: 'bank', id });
            return { status: 200, response: account! };
          }
          const now = new Date();
          const [after] = await tx
            .update(companyBankAccounts)
            .set({
              isPayrollAccount: body.isPayrollAccount,
              payrollMarkedBy: userIdOf(actor),
              payrollMarkedAt: now,
              updatedAt: now,
            })
            .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, id)))
            .returning();
          const account = await this.summaryOf(tx, scope, { kind: 'bank', id });
          await this.audit.record(tx, {
            action: body.isPayrollAccount
              ? 'company_bank_account.payroll_marked'
              : 'company_bank_account.payroll_unmarked',
            entityType: 'company_bank_accounts',
            entityId: id,
            before: { isPayrollAccount: before.isPayrollAccount },
            after: { isPayrollAccount: after!.isPayrollAccount },
          });
          return { status: 200, response: account! };
        },
      );
      return done.response;
    });
  }

  async balanceOf(tx: DbTransaction, scope: TxScope, account: AccountRef): Promise<string> {
    const linked = await this.linkedGlAccountId(tx, scope, account);
    const generation = await this.generation(tx, scope);
    if (linked === null || generation === 0) return '0.00';
    const [row] = await tx
      .select({
        amount: sql<string>`coalesce(sum(case when ${journalLines.debitNpr} > 0 then ${journalLines.amount} else -${journalLines.amount} end), 0)::text`,
      })
      .from(journalLines)
      .where(
        and(
          scoped(scope).where(journalLines),
          eq(journalLines.generation, generation),
          eq(journalLines.glAccountId, linked),
        ),
      );
    return money2(row?.amount ?? '0');
  }

  async summaryOf(
    tx: DbTransaction,
    scope: TxScope,
    account: AccountRef,
    knownLastDates?: ReadonlyMap<string, string>,
  ): Promise<BankAccountSummaryDto | undefined> {
    let row: { id: string; name: string; currency: string; isPayrollAccount: boolean } | undefined;
    if (account.kind === 'bank') {
      const [bank] = await tx
        .select({
          id: companyBankAccounts.id,
          name: companyBankAccounts.name,
          currency: companyBankAccounts.currency,
          isPayrollAccount: companyBankAccounts.isPayrollAccount,
        })
        .from(companyBankAccounts)
        .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, account.id)));
      row = bank;
    } else {
      const [cash] = await tx
        .select({ id: cashAccounts.id, name: cashAccounts.name, currency: cashAccounts.currency })
        .from(cashAccounts)
        .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, account.id)));
      row = cash === undefined ? undefined : { ...cash, isPayrollAccount: false };
    }
    if (row === undefined) return undefined;
    const lastDates =
      account.kind === 'bank'
        ? (knownLastDates ?? (await lastReconciledOn(tx, scope, [account.id])))
        : undefined;
    const linked = await this.linkedGlAccountId(tx, scope, account);
    const generation = await this.generation(tx, scope);
    let bookBalanceNpr = '0.00';
    if (linked !== null && generation !== 0) {
      const [nprRow] = await tx
        .select({
          amount: sql<string>`coalesce(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
        })
        .from(journalLines)
        .where(
          and(
            scoped(scope).where(journalLines),
            eq(journalLines.generation, generation),
            eq(journalLines.glAccountId, linked),
          ),
        );
      bookBalanceNpr = money2(nprRow?.amount ?? '0');
    }
    return {
      kind: account.kind,
      id: row.id,
      name: row.name,
      currency: row.currency as BankAccountSummaryDto['currency'],
      bookBalance: await this.balanceOf(tx, scope, account),
      bookBalanceNpr,
      lastReconciledOn: lastDates?.get(account.id) ?? null,
      isPayrollAccount: row.isPayrollAccount,
      linked: linked !== null,
    };
  }

  async linkedGlAccountId(
    tx: DbTransaction,
    scope: TxScope,
    account: AccountRef,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ id: glAccountLinks.glAccountId })
      .from(glAccountLinks)
      .where(
        and(
          scoped(scope).where(glAccountLinks),
          eq(
            glAccountLinks.ownerType,
            account.kind === 'bank' ? 'company_bank_account' : 'cash_account',
          ),
          eq(glAccountLinks.purpose, account.kind),
          eq(glAccountLinks.ownerId, account.id),
        ),
      );
    return row?.id ?? null;
  }

  async generation(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [row] = await tx
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    return row?.generation ?? 0;
  }

  private runningLines(
    opening: string,
    rows: readonly { debitNpr: string; amount: string }[],
  ): { moneyIn: string; moneyOut: string; balance: string }[] {
    let balance = new Decimal(opening);
    return rows.map((row) => {
      const amount = new Decimal(row.amount);
      const isIn = new Decimal(row.debitNpr).gt(0);
      const moneyIn = isIn ? amount : new Decimal(0);
      const moneyOut = isIn ? new Decimal(0) : amount;
      balance = balance.plus(moneyIn).minus(moneyOut);
      return { moneyIn: money2(moneyIn), moneyOut: money2(moneyOut), balance: money2(balance) };
    });
  }
}
