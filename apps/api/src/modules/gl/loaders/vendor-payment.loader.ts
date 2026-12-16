// Loader of a vendor payment (P7 unit F07): vendor_payment_made reads the payout's paid_on. The body that builds
// the v2 event is not written yet; the date provider below is what the poster's sweep filters, orders and counts
// by.
import type { PostingEventV2 } from '@bos/contracts';
import { openItems, payouts, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import { dateOf, money2 } from './loader-support';

@Injectable()
export class VendorPaymentPostingLoader implements PostingLoader {
  readonly eventTypes = ['vendor_payment_made'] as const;

  /** The payout's day (payouts.paid_on); NULL when the payout row is gone. */
  accountingDateSql(scope: TxScope): SQL {
    return sql`(SELECT po.paid_on FROM app.payouts po
       WHERE po.id = pe.source_id
         AND po.tenant_id = ${scope.tenantId} AND po.organization_id = ${scope.organizationId})`;
  }

  async load(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventRow,
  ): Promise<PostingEventV2 | null> {
    const [payout] = await tx
      .select()
      .from(payouts)
      .where(scoped(scope).where(payouts, eq(payouts.id, event.sourceId)));
    if (
      !payout ||
      !['confirmed', 'reversed'].includes(payout.status) ||
      payout.payeeKind !== 'vendor' ||
      payout.vendorId === null ||
      payout.amountNpr === null ||
      payout.fxRate === null
    )
      return null;
    const [item] = await tx
      .select({ id: openItems.id })
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, 'vendor_payment'), eq(openItems.sourceId, payout.id)),
        ),
      );
    if (!item) return null;
    const link =
      payout.fromBankAccountId !== null
        ? { ownerType: 'company_bank_account', ownerId: payout.fromBankAccountId }
        : payout.fromCashAccountId !== null
          ? { ownerType: 'cash_account', ownerId: payout.fromCashAccountId }
          : undefined;
    const components: PostingEventV2['components'] = [
      {
        key: 'paid',
        amount: money2(payout.amount),
        amountNpr: money2(payout.amountNpr),
        ...(link === undefined ? {} : { link }),
        dims: { openItemId: item.id },
        sourceMoney: {
          currency: payout.currency,
          fxRate: payout.fxRate,
          provenance: `${payout.id}:paid`,
        },
      } as PostingEventV2['components'][number],
    ];
    return {
      eventType: 'vendor_payment_made',
      sourceType: 'vendor_payment',
      sourceId: payout.id,
      accountingDate: dateOf(event, payout.paidOn),
      documentDate: payout.paidOn,
      ...(payout.number === null ? {} : { documentNumber: payout.number }),
      currency: payout.currency,
      fxRate: payout.fxRate,
      fxSource: payout.fxSource,
      fxDate: payout.fxDate,
      party: { kind: 'vendor', id: payout.vendorId },
      components,
    };
  }
}
