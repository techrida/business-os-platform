import type { PostingEventV2, TaxPaymentKind } from '@bos/contracts';
import { fiscalPeriods, scoped, taxPayments, type PayoutLineRow, type PayoutRow } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../payouts/payout.rules';
import { LedgerService } from '../../ledger/ledger.service';
import type { PayoutProofOwner } from '../../payouts/payout.rules';
import type { PayoutPayeeDescriber, PayoutPayeeHandler } from '../../payouts/payouts.service';

export const TAX_PAYEE_NAME = 'Inland Revenue Department';
export const TAX_PAYMENT_OWNER_TYPE = 'tax_payment';
export const TAX_PAYMENTS_CLOCK = Symbol('TAX_PAYMENTS_CLOCK');

export function taxPaymentPostingEvent(
  payout: PayoutRow,
  payments: readonly { kind: TaxPaymentKind; amount: string; periodName: string }[],
): PostingEventV2 {
  const link =
    payout.fromBankAccountId !== null
      ? { ownerType: 'company_bank_account', ownerId: payout.fromBankAccountId }
      : { ownerType: 'cash_account', ownerId: payout.fromCashAccountId! };
  const components = [];
  for (const kind of ['vat', 'tds'] as const) {
    const group = payments.filter((payment) => payment.kind === kind);
    if (group.length === 0) continue;
    const total = group
      .reduce((sum, payment) => sum.plus(new Dec(payment.amount)), new Dec(0))
      .toFixed(2);
    components.push({
      key: kind,
      amount: total,
      amountNpr: total,
      link,
      memo: `${kind === 'vat' ? 'VAT ' : 'TDS '}${group.map((payment) => payment.periodName).join(', ')}`,
    });
  }
  return {
    eventType: 'finance.tax_payment.confirmed',
    sourceType: 'tax_payout',
    sourceId: payout.id,
    accountingDate: payout.paidOn,
    documentDate: payout.paidOn,
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    components,
  };
}

export function taxPaymentReversalEvent(payout: PayoutRow, today: string): PostingEventV2 {
  return {
    eventType: 'finance.tax_payment.reversed',
    sourceType: 'tax_payout',
    sourceId: payout.id,
    accountingDate: today,
    documentDate: payout.paidOn,
    ...(payout.number !== null ? { documentNumber: payout.number } : {}),
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    components: [],
    reverses: {
      sourceType: 'tax_payout',
      sourceId: payout.id,
      eventType: 'finance.tax_payment.confirmed',
    },
  };
}

@Injectable()
export class TaxAuthorityPayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'tax_authority' as const;
  readonly describer: PayoutPayeeDescriber;

  constructor(
    private readonly ledger: LedgerService,
    @Optional() @Inject(TAX_PAYMENTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {
    this.describer = {
      payeeNames: (_tx, _scope, list) =>
        Promise.resolve(new Map(list.map((payout) => [payout.id, TAX_PAYEE_NAME]))),
      lineLabels: async (tx, scope, lines) => {
        const ids = lines
          .map((line) => line.taxPaymentId)
          .filter((id): id is string => id !== null);
        const labels = new Map<string, string>();
        if (ids.length === 0) return labels;
        const rows = await tx
          .select({
            id: taxPayments.id,
            kind: taxPayments.kind,
            name: fiscalPeriods.name,
          })
          .from(taxPayments)
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, taxPayments.tenantId),
              eq(fiscalPeriods.organizationId, taxPayments.organizationId),
              eq(fiscalPeriods.id, taxPayments.fiscalPeriodId),
            ),
          )
          .where(scoped(scope).where(taxPayments, inArray(taxPayments.id, ids)));
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const line of lines) {
          if (line.taxPaymentId === null) continue;
          const row = byId.get(line.taxPaymentId);
          if (row === undefined) continue;
          labels.set(line.id, `${row.kind === 'vat' ? 'VAT ' : 'TDS '}${row.name}`);
        }
        return labels;
      },
    };
  }

  async onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    for (const line of lines) {
      if (line.sourceKind !== 'tax_liability') {
        throw new Error(`tax payout line ${line.lineNo} is ${line.sourceKind}`);
      }
    }
    const payments = await tx
      .select({
        kind: taxPayments.kind,
        amount: taxPayments.amount,
        periodName: fiscalPeriods.name,
      })
      .from(taxPayments)
      .innerJoin(
        fiscalPeriods,
        and(
          eq(fiscalPeriods.tenantId, taxPayments.tenantId),
          eq(fiscalPeriods.organizationId, taxPayments.organizationId),
          eq(fiscalPeriods.id, taxPayments.fiscalPeriodId),
        ),
      )
      .where(scoped(scope).where(taxPayments, eq(taxPayments.payoutId, payout.id)))
      .orderBy(asc(taxPayments.createdAt), asc(taxPayments.id));
    await this.ledger.recordPosting(tx, scope, actor, taxPaymentPostingEvent(payout, payments));
  }

  async onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    _lines: PayoutLineRow[],
    _reason: string,
  ): Promise<void> {
    await this.ledger.recordPosting(
      tx,
      scope,
      actor,
      taxPaymentReversalEvent(payout, kathmanduDay(this.clock())),
    );
  }

  proofOwner(payout: PayoutRow): PayoutProofOwner {
    return { ownerType: TAX_PAYMENT_OWNER_TYPE, ownerId: payout.organizationId };
  }
}
