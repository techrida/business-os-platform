// Loader of the three customer documents (P7 unit F07): invoice_issued, debit_note_issued and
// credit_note_issued. The date provider below is what the poster's sweep filters, orders and counts by,
// so both agree with the day `load` returns.
import type { PostingEventV2 } from '@bos/contracts';
import { invoiceLines, invoices, openItems, scoped } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import { invoiceComponentAmounts } from './invoice-npr';
import { dateOf, money2 } from './loader-support';

@Injectable()
export class InvoicePostingLoader implements PostingLoader {
  readonly eventTypes = ['invoice_issued', 'debit_note_issued', 'credit_note_issued'] as const;

  /** The issued document's day (invoices.issue_date); NULL when the invoice row is gone. */
  accountingDateSql(scope: TxScope): SQL {
    return sql`(SELECT i.issue_date FROM app.invoices i
       WHERE i.id = pe.source_id
         AND i.tenant_id = ${scope.tenantId} AND i.organization_id = ${scope.organizationId})`;
  }

  async load(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventRow,
  ): Promise<PostingEventV2 | null> {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(scoped(scope).where(invoices, eq(invoices.id, event.sourceId)));
    if (
      !invoice ||
      invoice.status !== 'issued' ||
      invoice.customerPartyId === null ||
      invoice.fxRate === null ||
      invoice.amountNpr === null ||
      invoice.issueDate === null ||
      invoice.number === null
    )
      return null;

    const lines = await tx
      .select({ supplyKind: invoiceLines.supplyKind, taxable: invoiceLines.taxable })
      .from(invoiceLines)
      .where(scoped(scope).where(invoiceLines, eq(invoiceLines.invoiceId, invoice.id)));
    const goodsNet = lines
      .filter((line) => line.supplyKind === 'goods')
      .reduce((sum, line) => sum.plus(line.taxable), new Dec(0))
      .toFixed(2);
    const amounts = invoiceComponentAmounts({
      taxable: invoice.taxableVatAmount,
      vat: invoice.taxAmount,
      exempt: invoice.exemptAmount,
      zeroRated: invoice.zeroRatedAmount,
      fxRate: invoice.fxRate,
      amountNpr: invoice.amountNpr,
      goodsNet,
    });
    const itemSourceType =
      event.event === 'invoice_issued'
        ? 'tax_invoice'
        : event.event === 'debit_note_issued'
          ? 'debit_note'
          : 'credit_note';
    const [item] = await tx
      .select({ id: openItems.id })
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, itemSourceType), eq(openItems.sourceId, invoice.id)),
        ),
      );
    if (!item) return null;
    const dims = { openItemId: item.id };
    const components: PostingEventV2['components'] = [];
    for (const [key, amount, amountNpr] of [
      ['goods_net', amounts.goodsNet, amounts.goodsNpr],
      ['services_net', amounts.servicesNet, amounts.servicesNpr],
      ['vat', amounts.vat, amounts.vatNpr],
    ] as const) {
      if (amount.gt(0))
        components.push({
          key,
          amount: money2(amount),
          amountNpr: money2(amountNpr),
          dims,
          sourceMoney: {
            currency: invoice.currency,
            fxRate: invoice.fxRate,
            provenance: `${invoice.id}:${key}`,
          },
        } as PostingEventV2['components'][number]);
    }
    return {
      eventType: event.event,
      sourceType: event.sourceType,
      sourceId: invoice.id,
      accountingDate: dateOf(event, invoice.issueDate),
      documentDate: invoice.issueDate,
      documentNumber: invoice.number,
      currency: invoice.currency,
      fxRate: invoice.fxRate,
      fxSource: invoice.fxSource,
      fxDate: invoice.fxDate,
      party: { kind: 'customer', id: invoice.customerPartyId },
      components,
    };
  }
}
