// Loader of a customer receipt and its reversal (P7 unit F07): payment_verified reads payments.received_on,
// payment_reversed is dated by the event's own creation day. The body that builds the v2 event is not written
// yet; the date provider below is what the poster's sweep filters, orders and counts by.
import type { PostingEventV2 } from '@bos/contracts';
import { openItems, payments, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { kathmanduDay } from '../../invoices/invoice-support';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import { dateOf, money2, positive } from './loader-support';

@Injectable()
export class PaymentPostingLoader implements PostingLoader {
  readonly eventTypes = ['payment_verified', 'payment_reversed'] as const;

  /**
   * Verified: the receipt's day (payments.received_on), NULL when the row is gone. Reversed: the event's
   * creation day in Kathmandu, which is the day `load` derives because a v1 row has no stored accounting date.
   */
  accountingDateSql(scope: TxScope): SQL {
    return sql`CASE pe.event
       WHEN 'payment_verified' THEN (SELECT p.received_on FROM app.payments p
         WHERE p.id = pe.source_id
           AND p.tenant_id = ${scope.tenantId} AND p.organization_id = ${scope.organizationId})
       WHEN 'payment_reversed' THEN (pe.created_at AT TIME ZONE 'Asia/Kathmandu')::date
     END`;
  }

  async load(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventRow,
  ): Promise<PostingEventV2 | null> {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(scoped(scope).where(payments, eq(payments.id, event.sourceId)));
    if (
      !payment ||
      !['verified', 'reversed'].includes(payment.status) ||
      payment.customerPartyId === null ||
      payment.fxRate === null
    )
      return null;
    const common = {
      sourceType: 'payment',
      sourceId: payment.id,
      currency: payment.currency,
      fxRate: payment.fxRate,
      fxSource: payment.fxSource,
      fxDate: payment.fxDate,
      ...(payment.number === null ? {} : { documentNumber: payment.number }),
      party: { kind: 'customer' as const, id: payment.customerPartyId },
    };
    if (event.event === 'payment_reversed') {
      const reversalDate = dateOf(event, kathmanduDay(event.createdAt));
      return {
        ...common,
        eventType: 'payment_reversed',
        accountingDate: reversalDate,
        documentDate: reversalDate,
        components: [],
        reverses: { sourceType: 'payment', sourceId: payment.id, eventType: 'payment_verified' },
      };
    }
    const [item] = await tx
      .select({ id: openItems.id })
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, 'payment'), eq(openItems.sourceId, payment.id)),
        ),
      );
    if (!item || payment.amountNpr === null || payment.tdsNpr === null) return null;
    const dims = { openItemId: item.id };
    const components: PostingEventV2['components'] = [];
    if (positive(payment.amount))
      components.push({
        key: 'cash',
        amount: money2(payment.amount),
        amountNpr: money2(payment.amountNpr),
        dims,
        sourceMoney: {
          currency: payment.currency,
          fxRate: payment.fxRate,
          provenance: `${payment.id}:cash`,
        },
      } as PostingEventV2['components'][number]);
    if (positive(payment.tdsWithheld))
      components.push({
        key: 'tds_withheld',
        amount: money2(payment.tdsWithheld),
        amountNpr: money2(payment.tdsNpr),
        dims: {
          openItemId: item.id,
          ...(payment.withholdingCodeId ? { withholdingCodeId: payment.withholdingCodeId } : {}),
        },
        sourceMoney: {
          currency: payment.currency,
          fxRate: payment.fxRate,
          provenance: `${payment.id}:tds_withheld`,
        },
      } as PostingEventV2['components'][number]);
    return {
      ...common,
      eventType: 'payment_verified',
      accountingDate: dateOf(event, payment.receivedOn),
      documentDate: payment.receivedOn,
      components,
    };
  }
}
