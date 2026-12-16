import { Dec } from '@bos/money-rules';
import {
  bankEntries,
  glAccountLinks,
  glBooks,
  journalLines,
  journals,
  payments,
  payouts,
  scoped,
} from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, or } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { TieOutCheck } from '../gl/engine/tie-out.registry';
import { foldGroupTieOut } from '../gl/loaders/as-built-tie-outs';

type AccountLink = {
  glAccountId: string;
  ownerType: string;
  ownerId: string;
};

type AccountAmount = {
  bankAccountId: string | null;
  cashAccountId: string | null;
  amountNpr: string | null;
};

function addTo(map: Map<string, Dec>, key: string, value: string | null, sign = 1): void {
  if (value === null) return;
  map.set(key, (map.get(key) ?? new Dec(0)).plus(new Dec(value).times(sign)));
}

function bankAmountByAccount<T extends AccountAmount>(
  rows: readonly T[],
  field: 'bankAccountId' | 'cashAccountId',
): Map<string, Dec> {
  const totals = new Map<string, Dec>();
  for (const row of rows) {
    const id = row[field];
    if (id !== null) addTo(totals, id, row.amountNpr);
  }
  return totals;
}

@Injectable()
export class BankTieOut {
  check(): TieOutCheck {
    return {
      key: 'T9',
      label: 'Bank and cash',
      run: async (tx, scope, _asOf) => this.run(tx, scope),
    };
  }

  private async run(tx: DbTransaction, scope: TxScope) {
    const [book] = await tx
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    const generation = book?.generation ?? 0;
    if (generation === 0) return { left: '0.00', right: '0.00', explainedBy: null };

    const links = (await tx
      .select({
        glAccountId: glAccountLinks.glAccountId,
        ownerType: glAccountLinks.ownerType,
        ownerId: glAccountLinks.ownerId,
      })
      .from(glAccountLinks)
      .where(
        scoped(scope).where(
          glAccountLinks,
          or(
            and(
              eq(glAccountLinks.ownerType, 'company_bank_account'),
              eq(glAccountLinks.purpose, 'bank'),
            ),
            and(eq(glAccountLinks.ownerType, 'cash_account'), eq(glAccountLinks.purpose, 'cash')),
          ),
        ),
      )) as AccountLink[];
    if (links.length === 0) return { left: '0.00', right: '0.00', explainedBy: null };

    const accountIds = [...new Set(links.map((link) => link.glAccountId))];
    const bankIds = [
      ...new Set(
        links
          .filter((link) => link.ownerType === 'company_bank_account')
          .map((link) => link.ownerId),
      ),
    ];
    const cashIds = [
      ...new Set(
        links.filter((link) => link.ownerType === 'cash_account').map((link) => link.ownerId),
      ),
    ];

    const journalRows = await tx
      .select({
        glAccountId: journalLines.glAccountId,
        debitNpr: journalLines.debitNpr,
        creditNpr: journalLines.creditNpr,
        sourceType: journals.sourceType,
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
        scoped(scope).where(
          journalLines,
          and(
            eq(journalLines.generation, generation),
            inArray(journalLines.glAccountId, accountIds),
          ),
        ),
      );
    const ledgerByAccount = new Map<string, Dec>();
    const explainedByAccount = new Map<string, Dec>();
    for (const row of journalRows) {
      const movement = new Dec(row.debitNpr).minus(row.creditNpr);
      ledgerByAccount.set(
        row.glAccountId,
        (ledgerByAccount.get(row.glAccountId) ?? new Dec(0)).plus(movement),
      );
      if (
        !['payment', 'vendor_payment', 'bank_entry', 'employee_payout', 'tax_payout'].includes(
          row.sourceType,
        )
      ) {
        explainedByAccount.set(
          row.glAccountId,
          (explainedByAccount.get(row.glAccountId) ?? new Dec(0)).plus(movement),
        );
      }
    }

    const accountFilter = (
      bankColumn: typeof payments.depositBankAccountId,
      cashColumn: typeof payments.depositCashAccountId,
    ) =>
      or(
        ...(bankIds.length === 0 ? [] : [inArray(bankColumn, bankIds)]),
        ...(cashIds.length === 0 ? [] : [inArray(cashColumn, cashIds)]),
      );
    const paymentsFilter = accountFilter(
      payments.depositBankAccountId,
      payments.depositCashAccountId,
    );
    const payoutsFilter = or(
      ...(bankIds.length === 0 ? [] : [inArray(payouts.fromBankAccountId, bankIds)]),
      ...(cashIds.length === 0 ? [] : [inArray(payouts.fromCashAccountId, cashIds)]),
    );
    const entriesFilter = or(
      ...(bankIds.length === 0
        ? []
        : [
            inArray(bankEntries.fromBankAccountId, bankIds),
            inArray(bankEntries.toBankAccountId, bankIds),
          ]),
      ...(cashIds.length === 0
        ? []
        : [
            inArray(bankEntries.fromCashAccountId, cashIds),
            inArray(bankEntries.toCashAccountId, cashIds),
          ]),
    );

    const [paymentRows, payoutRows, entryRows] = await Promise.all([
      tx
        .select({
          bankAccountId: payments.depositBankAccountId,
          cashAccountId: payments.depositCashAccountId,
          amountNpr: payments.amountNpr,
        })
        .from(payments)
        .where(scoped(scope).where(payments, and(eq(payments.status, 'verified'), paymentsFilter))),
      tx
        .select({
          bankAccountId: payouts.fromBankAccountId,
          cashAccountId: payouts.fromCashAccountId,
          amountNpr: payouts.amountNpr,
          payeeKind: payouts.payeeKind,
          direction: payouts.direction,
        })
        .from(payouts)
        .where(scoped(scope).where(payouts, and(eq(payouts.status, 'confirmed'), payoutsFilter))),
      tx
        .select({
          fromBankAccountId: bankEntries.fromBankAccountId,
          fromCashAccountId: bankEntries.fromCashAccountId,
          toBankAccountId: bankEntries.toBankAccountId,
          toCashAccountId: bankEntries.toCashAccountId,
          amountNpr: bankEntries.amountNpr,
        })
        .from(bankEntries)
        .where(
          scoped(scope).where(bankEntries, and(eq(bankEntries.status, 'confirmed'), entriesFilter)),
        ),
    ]);

    const paymentByBank = bankAmountByAccount(paymentRows, 'bankAccountId');
    const paymentByCash = bankAmountByAccount(paymentRows, 'cashAccountId');
    const payPayouts = payoutRows.filter(
      (row) =>
        row.direction === 'pay' &&
        (row.payeeKind === 'vendor' ||
          row.payeeKind === 'employee' ||
          row.payeeKind === 'tax_authority'),
    );
    const employeeRefunds = payoutRows.filter(
      (row) => row.payeeKind === 'employee' && row.direction === 'collect',
    );
    const payoutByBank = bankAmountByAccount(payPayouts, 'bankAccountId');
    const payoutByCash = bankAmountByAccount(payPayouts, 'cashAccountId');
    const refundByBank = bankAmountByAccount(employeeRefunds, 'bankAccountId');
    const refundByCash = bankAmountByAccount(employeeRefunds, 'cashAccountId');
    const entryFromBank = new Map<string, Dec>();
    const entryFromCash = new Map<string, Dec>();
    const entryToBank = new Map<string, Dec>();
    const entryToCash = new Map<string, Dec>();
    for (const row of entryRows) {
      if (row.fromBankAccountId !== null)
        addTo(entryFromBank, row.fromBankAccountId, row.amountNpr);
      if (row.fromCashAccountId !== null)
        addTo(entryFromCash, row.fromCashAccountId, row.amountNpr);
      if (row.toBankAccountId !== null) addTo(entryToBank, row.toBankAccountId, row.amountNpr);
      if (row.toCashAccountId !== null) addTo(entryToCash, row.toCashAccountId, row.amountNpr);
    }

    const linksByGl = new Map<string, AccountLink[]>();
    for (const link of links) {
      const group = linksByGl.get(link.glAccountId) ?? [];
      group.push(link);
      linksByGl.set(link.glAccountId, group);
    }
    return foldGroupTieOut(
      [...linksByGl].map(([glAccountId, owners]) => {
        const ownerRecords = owners.reduce((sum, owner) => {
          if (owner.ownerType === 'company_bank_account') {
            return sum
              .plus(paymentByBank.get(owner.ownerId) ?? 0)
              .minus(payoutByBank.get(owner.ownerId) ?? 0)
              .plus(refundByBank.get(owner.ownerId) ?? 0)
              .plus(entryToBank.get(owner.ownerId) ?? 0)
              .minus(entryFromBank.get(owner.ownerId) ?? 0);
          }
          return sum
            .plus(paymentByCash.get(owner.ownerId) ?? 0)
            .minus(payoutByCash.get(owner.ownerId) ?? 0)
            .plus(refundByCash.get(owner.ownerId) ?? 0)
            .plus(entryToCash.get(owner.ownerId) ?? 0)
            .minus(entryFromCash.get(owner.ownerId) ?? 0);
        }, new Dec(0));
        const records = (explainedByAccount.get(glAccountId) ?? new Dec(0)).plus(ownerRecords);
        return {
          key: glAccountId,
          ledger: ledgerByAccount.get(glAccountId) ?? new Dec(0),
          records,
        };
      }),
    );
  }
}
