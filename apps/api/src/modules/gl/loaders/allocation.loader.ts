// Loader of an allocation and its reversal (P7 unit F07). Both are dated by the allocation row's creation day
// in Kathmandu. Unproven NPR consumption blocks before an empty event or a reversal copy. The date provider
// is what the poster's sweep filters, orders and counts by.
import type { PostingEventV2 } from '@bos/contracts';
import { openItemAllocations, openItems, postingEvents, scoped } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';

import { kathmanduDay } from '../../invoices/invoice-support';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import {
  consumptionForPosting,
  fxPostingKind,
  isOffsetAllocation,
  reversalIdentity,
} from './allocation-npr';
import { dateOf, money2, positive } from './loader-support';

@Injectable()
export class AllocationPostingLoader implements PostingLoader {
  readonly eventTypes = ['allocation', 'allocation_reversed'] as const;

  /** The allocation row's creation day in Kathmandu; NULL when the row is gone. */
  accountingDateSql(scope: TxScope): SQL {
    return sql`(SELECT (a.created_at AT TIME ZONE 'Asia/Kathmandu')::date FROM app.open_item_allocations a
       WHERE a.id = pe.source_id
         AND a.tenant_id = ${scope.tenantId} AND a.organization_id = ${scope.organizationId})`;
  }

  async load(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventRow,
  ): Promise<PostingEventV2 | null> {
    const [row] = await tx
      .select()
      .from(openItemAllocations)
      .where(scoped(scope).where(openItemAllocations, eq(openItemAllocations.id, event.sourceId)));
    if (!row) return null;
    const originalId = event.event === 'allocation_reversed' ? row.reversesAllocationId : row.id;
    if (event.event === 'allocation_reversed' && originalId === null) return null;
    const [original] =
      originalId === row.id
        ? [row]
        : await tx
            .select()
            .from(openItemAllocations)
            .where(
              scoped(scope).where(openItemAllocations, eq(openItemAllocations.id, originalId!)),
            );
    if (!original || original.reversesAllocationId !== null) return null;
    const items = await tx
      .select()
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          inArray(openItems.id, [original.debitItemId, original.creditItemId]),
        ),
      );
    if (items.length !== 2) return null;
    const debit = items.find((item) => item.id === original.debitItemId)!;
    const credit = items.find((item) => item.id === original.creditItemId)!;
    if (
      debit.side !== credit.side ||
      debit.currency !== credit.currency ||
      debit.customerPartyId !== credit.customerPartyId ||
      debit.vendorPartyId !== credit.vendorPartyId
    )
      return null;
    const party =
      debit.side === 'receivable'
        ? debit.customerPartyId === null
          ? null
          : { kind: 'customer' as const, id: debit.customerPartyId }
        : debit.vendorPartyId === null
          ? null
          : { kind: 'vendor' as const, id: debit.vendorPartyId };
    if (party === null) return null;
    const date = dateOf(event, kathmanduDay(row.createdAt));
    const common = {
      sourceType: 'allocation',
      sourceId: row.id,
      accountingDate: date,
      documentDate: date,
      currency: debit.currency,
      fxRate: debit.fxRate,
      fxSource: debit.fxSource,
      fxDate: debit.fxDate,
      party,
    };
    if (isOffsetAllocation(debit, credit)) {
      return { ...common, eventType: event.event, components: [] };
    }
    const shell: PostingEventV2 = { ...common, eventType: event.event, components: [] };
    if (event.event === 'allocation_reversed') {
      const [parentEvent] = await tx
        .select({ payload: postingEvents.payload })
        .from(postingEvents)
        .where(
          scoped(scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, original.id),
              eq(postingEvents.event, 'allocation'),
            ),
          ),
        );
      const parent = consumptionForPosting(parentEvent?.payload ?? null);
      if (!parent.ok) return blocked(shell, parent.cause);
      const identity = reversalIdentity(parent.consumption, event.payload);
      if (identity === 'conflict') return blocked(shell, 'conflicting_postings');
      return {
        ...shell,
        reverses: { sourceType: 'allocation', sourceId: original.id, eventType: 'allocation' },
      };
    }

    const taken = consumptionForPosting(event.payload);
    if (!taken.ok) return blocked(shell, taken.cause);
    const debitNpr = new Dec(taken.consumption.debitNpr);
    const creditNpr = new Dec(taken.consumption.creditNpr);
    if (debitNpr.isNegative() || creditNpr.isNegative()) return blocked(shell, 'malformed_history');
    const amount = money2(row.amount);
    if (!positive(amount)) return null;
    const components: PostingEventV2['components'] = [];
    const creditItemKey = debit.side === 'receivable' ? 'ar_advance_applied' : 'ap_settled';
    const debitItemKey = debit.side === 'receivable' ? 'ar_settled' : 'ap_advance_applied';
    components.push({
      key: creditItemKey,
      amount,
      amountNpr: money2(creditNpr),
      dims: { openItemId: credit.id },
      sourceMoney: {
        currency: credit.currency,
        fxRate: credit.fxRate,
        provenance: `${row.id}:${creditItemKey}`,
      },
    } as PostingEventV2['components'][number]);
    components.push({
      key: debitItemKey,
      amount,
      amountNpr: money2(debitNpr),
      dims: { openItemId: debit.id },
      sourceMoney: {
        currency: debit.currency,
        fxRate: debit.fxRate,
        provenance: `${row.id}:${debitItemKey}`,
      },
    } as PostingEventV2['components'][number]);
    const kind = fxPostingKind(debit.fxRate, credit.fxRate, debitNpr, creditNpr);
    if (kind === 'gain' || kind === 'loss') {
      const diff = creditNpr.minus(debitNpr).abs();
      components.push({
        key: kind === 'gain' ? 'fx_gain' : 'fx_loss',
        amount: '0.00',
        amountNpr: money2(diff),
        sourceMoney: {
          currency: 'NPR',
          fxRate: '1',
          provenance: `${row.id}:${kind === 'gain' ? 'fx_gain' : 'fx_loss'}`,
        },
      } as PostingEventV2['components'][number]);
    }
    return { ...common, eventType: event.event, components };
  }
}

/** Visible posting block. No `reverses`, so a missed check cannot copy a journal the take does not prove. */
function blocked(event: PostingEventV2, cause: string): PostingEventV2 {
  return Object.assign(event, {
    sourceFailure: {
      ok: false as const,
      code: 'SOURCE_MISSING' as const,
      detail: { eventType: event.eventType, cause, phase: 'preflight' },
    },
  });
}
