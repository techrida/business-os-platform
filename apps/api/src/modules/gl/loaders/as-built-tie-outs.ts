// The seven as-built tie-outs (P7 unit F07, T2 to T8). Each check compares a ledger movement with the
// subledger or register record it must agree with, and T3 to T5 fold their per-party groups so a
// difference cannot hide behind matching totals (names/finance/api.md section 3).
import { Dec } from '@bos/money-rules';
import {
  glAccountRoles,
  glBooks,
  invoiceLines,
  invoices,
  journalLines,
  journals,
  openItemBalances,
  openItems,
  payments,
  postingEvents,
  scoped,
  taxCodes,
  taxPayments,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import { SALES_VAT_REGISTER_KINDS } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte, ne, notInArray, or, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { TieOutCheck } from '../engine/tie-out.registry';
import { billComponentAmounts } from './bill-npr';
import { invoiceComponentAmounts } from './invoice-npr';
import { kathmanduDay } from '../../invoices/invoice-support';
import { money2 } from './loader-support';

/** The "Tie-out" column of parts/design-finance.md:507-516. */
export const AS_BUILT_TIE_OUT_LABELS = {
  T2: 'Balance',
  T3: 'Receivables',
  T4: 'Customer advances',
  T5: 'Payables',
  T6: 'Sales VAT',
  T7: 'Purchase VAT',
  T8: 'TDS',
} as const;

/** One per-party (or per-currency) pair; `key` is `${currency}:${partyId}`. */
export interface TieOutGroup {
  key: string;
  ledger: Dec;
  records: Dec;
}

/** All groups agree: the two totals. Otherwise the first differing group (by key) as left and right. */
export function foldGroupTieOut(groups: readonly TieOutGroup[]): {
  left: string;
  right: string;
  explainedBy: null;
} {
  const sorted = [...groups]
    .filter((group) => !group.ledger.isZero() || !group.records.isZero())
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const differing = sorted.find((group) => !group.ledger.eq(group.records));
  if (differing !== undefined) {
    return { left: money2(differing.ledger), right: money2(differing.records), explainedBy: null };
  }
  const ledger = sorted.reduce((sum, group) => sum.plus(group.ledger), new Dec(0));
  const records = sorted.reduce((sum, group) => sum.plus(group.records), new Dec(0));
  return { left: money2(ledger), right: money2(records), explainedBy: null };
}

@Injectable()
export class AsBuiltTieOuts {
  private async generation(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [book] = await tx
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    return book?.generation ?? 0;
  }

  private async booksStartDate(tx: DbTransaction, scope: TxScope): Promise<string | null> {
    const [book] = await tx
      .select({ start: glBooks.booksStartDate })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    return book?.start ?? null;
  }

  private async roleAccounts(
    tx: DbTransaction,
    scope: TxScope,
    roleKey: string,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: glAccountRoles.glAccountId })
      .from(glAccountRoles)
      .where(
        and(
          eq(glAccountRoles.tenantId, scope.tenantId),
          eq(glAccountRoles.organizationId, scope.organizationId),
          eq(glAccountRoles.roleKey, roleKey),
        ),
      );
    return [...new Set(rows.map((row) => row.id))];
  }

  private async lines(
    tx: DbTransaction,
    scope: TxScope,
    accountIds: string[],
    asOf?: string,
    from?: string | null,
    movement = false,
    excludeSourceTypes: readonly string[] = [],
  ) {
    if (accountIds.length === 0) return [];
    return tx
      .select({
        debitNpr: journalLines.debitNpr,
        creditNpr: journalLines.creditNpr,
        amount: journalLines.amount,
        currency: journalLines.currency,
        customerPartyId: journalLines.customerPartyId,
        vendorPartyId: journalLines.vendorPartyId,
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
          eq(journalLines.tenantId, scope.tenantId),
          eq(journalLines.organizationId, scope.organizationId),
          eq(journalLines.generation, await this.generation(tx, scope)),
          inArray(journalLines.glAccountId, accountIds),
          ...(asOf === undefined ? [] : [lte(journalLines.accountingDate, asOf)]),
          ...(from == null ? [] : [gte(journalLines.accountingDate, from)]),
          ...(movement ? [ne(journals.journalType, 'opening')] : []),
          ...(excludeSourceTypes.length > 0
            ? [notInArray(journals.sourceType, [...excludeSourceTypes])]
            : []),
        ),
      );
  }

  private async balanceGroups(
    tx: DbTransaction,
    scope: TxScope,
    roles: string[],
    asOf?: string,
  ): Promise<Map<string, { ledger: Dec; records: Dec }>> {
    const accountIds = (
      await Promise.all(roles.map((role) => this.roleAccounts(tx, scope, role)))
    ).flat();
    const lines = await this.lines(tx, scope, [...new Set(accountIds)], asOf);
    const groups = new Map<string, { ledger: Dec; records: Dec }>();
    for (const line of lines) {
      const partyId = line.customerPartyId ?? line.vendorPartyId ?? 'none';
      const key = `${line.currency}:${partyId}`;
      const group = groups.get(key) ?? { ledger: new Dec(0), records: new Dec(0) };
      group.ledger = group.ledger.plus(
        new Dec(line.debitNpr).gt(0) ? line.amount : new Dec(line.amount).negated(),
      );
      groups.set(key, group);
    }
    return groups;
  }

  private async openGroups(
    tx: DbTransaction,
    scope: TxScope,
    side: 'receivable' | 'payable',
    direction?: 'debit' | 'credit',
  ) {
    const rows = await tx
      .select({
        openAmount: openItemBalances.openAmount,
        currency: openItemBalances.currency,
        customerPartyId: openItemBalances.customerPartyId,
        vendorPartyId: openItemBalances.vendorPartyId,
        direction: openItemBalances.direction,
      })
      .from(openItemBalances)
      .where(
        and(
          eq(openItemBalances.tenantId, scope.tenantId),
          eq(openItemBalances.organizationId, scope.organizationId),
          eq(openItemBalances.side, side),
          ...(direction === undefined ? [] : [eq(openItemBalances.direction, direction)]),
        ),
      );
    const groups = new Map<string, Dec>();
    for (const row of rows) {
      const partyId = row.customerPartyId ?? row.vendorPartyId ?? 'none';
      const key = `${row.currency}:${partyId}`;
      const signed =
        direction === undefined && row.direction === 'debit'
          ? new Dec(row.openAmount).negated()
          : new Dec(row.openAmount);
      groups.set(key, (groups.get(key) ?? new Dec(0)).plus(signed));
    }
    return groups;
  }

  /** T2 to T8 compare the ledger with the source registers and subledgers. */
  checks(): TieOutCheck[] {
    return [
      {
        key: 'T2',
        label: AS_BUILT_TIE_OUT_LABELS.T2,
        run: async (tx, scope, asOf) => {
          const generation = await this.generation(tx, scope);
          const rows = await tx
            .select({ debitNpr: journalLines.debitNpr, creditNpr: journalLines.creditNpr })
            .from(journalLines)
            .where(
              and(
                eq(journalLines.tenantId, scope.tenantId),
                eq(journalLines.organizationId, scope.organizationId),
                eq(journalLines.generation, generation),
                lte(journalLines.accountingDate, asOf),
              ),
            );
          const debit = rows.reduce((sum, row) => sum.plus(row.debitNpr), new Dec(0));
          const credit = rows.reduce((sum, row) => sum.plus(row.creditNpr), new Dec(0));
          return { left: money2(debit), right: money2(credit), explainedBy: null };
        },
      },
      {
        key: 'T3',
        label: AS_BUILT_TIE_OUT_LABELS.T3,
        run: async (tx, scope) => {
          const ledger = await this.balanceGroups(tx, scope, ['ar_control']);
          const records = await this.openGroups(tx, scope, 'receivable', 'debit');
          return foldGroupTieOut(
            [...new Set([...ledger.keys(), ...records.keys()])].map((key) => ({
              key,
              ledger: ledger.get(key)?.ledger ?? new Dec(0),
              records: records.get(key) ?? new Dec(0),
            })),
          );
        },
      },
      {
        key: 'T4',
        label: AS_BUILT_TIE_OUT_LABELS.T4,
        run: async (tx, scope) => {
          const ledger = await this.balanceGroups(tx, scope, ['customer_advances']);
          for (const group of ledger.values()) group.ledger = group.ledger.negated();
          const records = await this.openGroups(tx, scope, 'receivable', 'credit');
          return foldGroupTieOut(
            [...new Set([...ledger.keys(), ...records.keys()])].map((key) => ({
              key,
              ledger: ledger.get(key)?.ledger ?? new Dec(0),
              records: records.get(key) ?? new Dec(0),
            })),
          );
        },
      },
      {
        key: 'T5',
        label: AS_BUILT_TIE_OUT_LABELS.T5,
        run: async (tx, scope) => {
          const ap = await this.balanceGroups(tx, scope, ['ap_control']);
          const advances = await this.balanceGroups(tx, scope, ['vendor_advances']);
          const owed = await this.openGroups(tx, scope, 'payable', 'credit');
          const prepaid = await this.openGroups(tx, scope, 'payable', 'debit');
          const keys = new Set([
            ...ap.keys(),
            ...advances.keys(),
            ...owed.keys(),
            ...prepaid.keys(),
          ]);
          return foldGroupTieOut(
            [...keys].flatMap((key) => [
              {
                key: `ap_control:${key}`,
                ledger: (ap.get(key)?.ledger ?? new Dec(0)).negated(),
                records: owed.get(key) ?? new Dec(0),
              },
              {
                key: `vendor_advances:${key}`,
                ledger: (advances.get(key)?.ledger ?? new Dec(0)).negated(),
                records: (prepaid.get(key) ?? new Dec(0)).negated(),
              },
            ]),
          );
        },
      },
      {
        key: 'T6',
        label: AS_BUILT_TIE_OUT_LABELS.T6,
        run: async (tx, scope, asOf) => {
          const start = await this.booksStartDate(tx, scope);
          const role = await this.roleAccounts(tx, scope, 'vat_output');
          const lines = await this.lines(tx, scope, role, asOf, start, true, ['tax_return']);
          const ledger = lines.reduce(
            (sum, row) => sum.plus(row.creditNpr).minus(row.debitNpr),
            new Dec(0),
          );
          const docs = await tx
            .select()
            .from(invoices)
            .where(
              and(
                eq(invoices.tenantId, scope.tenantId),
                eq(invoices.organizationId, scope.organizationId),
                eq(invoices.status, 'issued'),
                inArray(invoices.kind, [...SALES_VAT_REGISTER_KINDS]),
                sql`coalesce(${invoices.taxPeriodDate}, ${invoices.issueDate}) <= ${asOf}`,
                ...(start === null ? [] : [gte(invoices.issueDate, start)]),
              ),
            );
          let records = new Dec(0);
          for (const doc of docs) {
            if (doc.issueDate === null || doc.fxRate === null || doc.amountNpr === null) continue;
            const rows = await tx
              .select({ supplyKind: invoiceLines.supplyKind, taxable: invoiceLines.taxable })
              .from(invoiceLines)
              .where(scoped(scope).where(invoiceLines, eq(invoiceLines.invoiceId, doc.id)));
            const goods = rows
              .filter((row) => row.supplyKind === 'goods')
              .reduce((sum, row) => sum.plus(row.taxable), new Dec(0));
            const amounts = invoiceComponentAmounts({
              taxable: doc.taxableVatAmount,
              vat: doc.taxAmount,
              exempt: doc.exemptAmount,
              zeroRated: doc.zeroRatedAmount,
              fxRate: doc.fxRate,
              amountNpr: doc.amountNpr,
              goodsNet: goods.toFixed(2),
            });
            records = records.plus(
              doc.kind === 'credit_note' ? amounts.vatNpr.negated() : amounts.vatNpr,
            );
          }
          return { left: money2(ledger), right: money2(records), explainedBy: null };
        },
      },
      {
        key: 'T7',
        label: AS_BUILT_TIE_OUT_LABELS.T7,
        run: async (tx, scope, asOf) => {
          const start = await this.booksStartDate(tx, scope);
          const role = await this.roleAccounts(tx, scope, 'vat_input');
          const lines = await this.lines(tx, scope, role, asOf, start, true, ['tax_return']);
          const ledger = lines.reduce(
            (sum, row) => sum.plus(row.debitNpr).minus(row.creditNpr),
            new Dec(0),
          );
          const bills = await tx
            .select()
            .from(vendorBills)
            .where(
              and(
                eq(vendorBills.tenantId, scope.tenantId),
                eq(vendorBills.organizationId, scope.organizationId),
                sql`coalesce(${vendorBills.taxPeriodDate}, ${vendorBills.invoiceDate}) <= ${asOf}`,
                ...(start === null ? [] : [gte(vendorBills.invoiceDate, start)]),
                or(
                  inArray(vendorBills.status, ['approved', 'partially_paid', 'paid']),
                  and(eq(vendorBills.kind, 'bill'), eq(vendorBills.status, 'voided')),
                ),
              ),
            );
          let records = new Dec(0);
          for (const bill of bills) {
            if (bill.fxRate === null || bill.payableTotalNpr === null) continue;
            if (bill.kind === 'bill' && bill.status === 'voided') {
              const [voidItem] = await tx
                .select({ documentDate: openItems.documentDate })
                .from(openItems)
                .where(
                  scoped(scope).where(
                    openItems,
                    and(
                      eq(openItems.sourceType, 'vendor_debit_note'),
                      eq(openItems.sourceId, bill.id),
                    ),
                  ),
                );
              if (!voidItem || voidItem.documentDate <= asOf) continue;
            }
            const lineRows = await tx
              .select({
                lineId: vendorBillLines.id,
                accountId: vendorBillLines.accountId,
                projectId: vendorBillLines.projectId,
                costCenterId: vendorBillLines.costCenterId,
                taxCodeId: vendorBillLines.taxCodeId,
                withholdingCodeId: vendorBillLines.withholdingCodeId,
                net: vendorBillLines.netAmount,
                vat: vendorBillLines.vatAmount,
                tds: vendorBillLines.tdsAmount,
                creditable: taxCodes.creditable,
              })
              .from(vendorBillLines)
              .innerJoin(
                taxCodes,
                and(
                  eq(taxCodes.tenantId, vendorBillLines.tenantId),
                  eq(taxCodes.id, vendorBillLines.taxCodeId),
                ),
              )
              .where(
                scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.id)),
              )
              .orderBy(asc(vendorBillLines.lineNo));
            const amounts = billComponentAmounts({
              currency: bill.currency,
              fxRate: bill.fxRate,
              payableTotalNpr: bill.payableTotalNpr,
              tdsTotal: bill.tdsTotal,
              lines: lineRows,
            });
            const sign = bill.kind === 'vendor_credit_note' ? -1 : 1;
            records = records.plus(
              amounts.reduce((sum, row) => sum.plus(row.vatInputNpr), new Dec(0)).times(sign),
            );
          }
          return { left: money2(ledger), right: money2(records), explainedBy: null };
        },
      },
      // T8 subtracts confirmed TDS payments to the tax office (P7 F21) by their posting day.
      {
        key: 'T8',
        label: AS_BUILT_TIE_OUT_LABELS.T8,
        run: async (tx, scope, asOf) => {
          const start = await this.booksStartDate(tx, scope);
          const payable = await this.roleAccounts(tx, scope, 'tds_payable');
          const receivable = await this.roleAccounts(tx, scope, 'tds_receivable');
          const [p, r] = await Promise.all([
            this.lines(tx, scope, payable, asOf, start, true),
            this.lines(tx, scope, receivable, asOf, start, true),
          ]);
          const payableLedger = p.reduce(
            (sum, row) => sum.plus(row.creditNpr).minus(row.debitNpr),
            new Dec(0),
          );
          const receivableLedger = r.reduce(
            (sum, row) => sum.plus(row.debitNpr).minus(row.creditNpr),
            new Dec(0),
          );
          const bills = await tx
            .select()
            .from(vendorBills)
            .where(
              and(
                eq(vendorBills.tenantId, scope.tenantId),
                eq(vendorBills.organizationId, scope.organizationId),
                sql`coalesce(${vendorBills.taxPeriodDate}, ${vendorBills.invoiceDate}) <= ${asOf}`,
                ...(start === null ? [] : [gte(vendorBills.invoiceDate, start)]),
                or(
                  inArray(vendorBills.status, ['approved', 'partially_paid', 'paid']),
                  and(eq(vendorBills.kind, 'bill'), eq(vendorBills.status, 'voided')),
                ),
              ),
            );
          let billTds = new Dec(0);
          for (const bill of bills) {
            if (bill.kind === 'bill' && bill.status === 'voided') {
              const [voidItem] = await tx
                .select({ documentDate: openItems.documentDate })
                .from(openItems)
                .where(
                  scoped(scope).where(
                    openItems,
                    and(
                      eq(openItems.sourceType, 'vendor_debit_note'),
                      eq(openItems.sourceId, bill.id),
                    ),
                  ),
                );
              if (!voidItem || voidItem.documentDate <= asOf) continue;
            }
            if (bill.fxRate === null || bill.payableTotalNpr === null) continue;
            const lineRows = await tx
              .select({
                lineId: vendorBillLines.id,
                accountId: vendorBillLines.accountId,
                projectId: vendorBillLines.projectId,
                costCenterId: vendorBillLines.costCenterId,
                taxCodeId: vendorBillLines.taxCodeId,
                withholdingCodeId: vendorBillLines.withholdingCodeId,
                net: vendorBillLines.netAmount,
                vat: vendorBillLines.vatAmount,
                tds: vendorBillLines.tdsAmount,
                creditable: taxCodes.creditable,
              })
              .from(vendorBillLines)
              .innerJoin(
                taxCodes,
                and(
                  eq(taxCodes.tenantId, vendorBillLines.tenantId),
                  eq(taxCodes.id, vendorBillLines.taxCodeId),
                ),
              )
              .where(
                scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.id)),
              )
              .orderBy(asc(vendorBillLines.lineNo));
            const amounts = billComponentAmounts({
              currency: bill.currency,
              fxRate: bill.fxRate,
              payableTotalNpr: bill.payableTotalNpr,
              tdsTotal: bill.tdsTotal,
              lines: lineRows,
            });
            const sign = bill.kind === 'vendor_credit_note' ? -1 : 1;
            billTds = billTds.plus(
              amounts.reduce((sum, row) => sum.plus(row.tdsNpr), new Dec(0)).times(sign),
            );
          }
          let receiptTds = new Dec(0);
          const receiptRows = await tx
            .select()
            .from(payments)
            .where(
              and(
                eq(payments.tenantId, scope.tenantId),
                eq(payments.organizationId, scope.organizationId),
                lte(payments.receivedOn, asOf),
                ...(start === null ? [] : [gte(payments.receivedOn, start)]),
                or(eq(payments.status, 'verified'), eq(payments.status, 'reversed')),
              ),
            );
          for (const payment of receiptRows) {
            if (payment.status === 'verified') receiptTds = receiptTds.plus(payment.tdsNpr ?? '0');
            else {
              const [reversal] = await tx
                .select({
                  accountingDate: postingEvents.accountingDate,
                  createdAt: postingEvents.createdAt,
                })
                .from(postingEvents)
                .where(
                  and(
                    eq(postingEvents.tenantId, scope.tenantId),
                    eq(postingEvents.organizationId, scope.organizationId),
                    eq(postingEvents.sourceType, 'payment'),
                    eq(postingEvents.sourceId, payment.id),
                    eq(postingEvents.event, 'payment_reversed'),
                  ),
                );
              const reversalDate =
                reversal?.accountingDate ?? (reversal ? kathmanduDay(reversal.createdAt) : null);
              if (reversalDate !== null && reversalDate > asOf)
                receiptTds = receiptTds.plus(payment.tdsNpr ?? '0');
            }
          }
          const confirmedPayments = await tx
            .select({ sourceId: postingEvents.sourceId })
            .from(postingEvents)
            .where(
              scoped(scope).where(
                postingEvents,
                and(
                  eq(postingEvents.event, 'finance.tax_payment.confirmed'),
                  sql`${postingEvents.accountingDate} <= ${asOf}`,
                ),
              ),
            );
          const reversedPayments = await tx
            .select({ sourceId: postingEvents.sourceId })
            .from(postingEvents)
            .where(
              scoped(scope).where(
                postingEvents,
                and(
                  eq(postingEvents.event, 'finance.tax_payment.reversed'),
                  sql`${postingEvents.accountingDate} <= ${asOf}`,
                ),
              ),
            );
          const paidIds = new Set(confirmedPayments.map((row) => row.sourceId));
          for (const row of reversedPayments) paidIds.delete(row.sourceId);
          let tdsPaidAsOf = new Dec(0);
          if (paidIds.size > 0) {
            const paidRows = await tx
              .select({ amount: taxPayments.amount })
              .from(taxPayments)
              .where(
                scoped(scope).where(
                  taxPayments,
                  and(eq(taxPayments.kind, 'tds'), inArray(taxPayments.payoutId, [...paidIds])),
                ),
              );
            tdsPaidAsOf = paidRows.reduce(
              (total, row) => total.plus(new Dec(row.amount)),
              new Dec(0),
            );
          }
          return foldGroupTieOut([
            { key: 'tds_payable', ledger: payableLedger, records: billTds.minus(tdsPaidAsOf) },
            { key: 'tds_receivable', ledger: receivableLedger, records: receiptTds },
          ]);
        },
      },
    ];
  }
}
