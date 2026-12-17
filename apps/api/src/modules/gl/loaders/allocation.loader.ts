// Loader of an allocation and its reversal (P7 unit F07). Both are dated by the allocation row's creation day
// in Kathmandu. Frozen consumption snapshots win; legacy allocations resolve only from authoritative posted
// journals or complete scoped audit insertion order across both items, failing closed on ambiguity or mixed
// version boundaries. The date provider is what the poster's sweep filters, orders and counts by.
import type { PostingEventV2 } from '@bos/contracts';
import {
  journalLines,
  journals,
  openItemAllocations,
  openItems,
  postingEvents,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';

import { kathmanduDay } from '../../invoices/invoice-support';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import {
  type AllocationConsumption,
  type AuthoritativeJournalResult,
  consumptionForPosting,
  extractAuthoritativeJournalTake,
  fxPostingKind,
  isOffsetAllocation,
  type LegacyAllocationFact,
  type LegacyAuditAnchor,
  type LegacyOpenItem,
  parseAllocationConsumption,
  type PostedJournalFact,
  resolveLegacyAllocationTake,
  reversalIdentity,
  type UnresolvedReason,
  validateAllocationEventPayload,
  validateReversalEventPayload,
} from './allocation-npr';
import { dateOf, money2, positive } from './loader-support';

type AllocationRow = typeof openItemAllocations.$inferSelect;
type OpenItemRow = typeof openItems.$inferSelect;

interface AuditAnchorRow extends Record<string, unknown> {
  allocation_id: string;
  anchor_count: number;
  chain_month: string | null;
  seq: string | null;
  anchor_valid: boolean | null;
}

// The history is read as one scoped set. Refuse oversized legacy prefixes rather than
// issuing unbounded audit and journal lookups or inferring from a partial prefix.
const MAX_LEGACY_RELATED_ALLOCATIONS = 1_000;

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
    if (event.sourceType !== 'allocation') return null;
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
      const reversalCheck = validateReversalEventPayload(
        event.payload,
        {
          reversesAllocationId: original.id,
          debitItemId: row.debitItemId,
          creditItemId: row.creditItemId,
          amount: row.amount,
        },
        debit.currency,
      );
      if (!reversalCheck.ok) return blocked(shell, reversalCheck.cause);
      if (reversalCheck.hasConsumption) {
        const parsedReversal = parseExplicitConsumption(event.payload);
        if (!parsedReversal.ok) return blocked(shell, parsedReversal.cause);
      }

      const [parentEvent] = await tx
        .select()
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
      if (!parentEvent) return blocked(shell, 'malformed_history');
      const parent = await this.resolveForwardConsumption(
        tx,
        scope,
        original,
        debit,
        credit,
        parentEvent,
        { id: row.id, eventId: event.id },
      );
      if (!parent.ok) return blocked(shell, parent.cause);
      const identity = reversalIdentity(parent.consumption, event.payload);
      if (identity === 'conflict') return blocked(shell, 'conflicting_postings');
      return {
        ...shell,
        reverses: { sourceType: 'allocation', sourceId: original.id, eventType: 'allocation' },
      };
    }

    const amount = money2(row.amount);
    if (!positive(amount)) return null;

    const taken = await this.resolveForwardConsumption(tx, scope, row, debit, credit, event);
    if (!taken.ok) return blocked(shell, taken.cause);
    const debitNpr = new Dec(taken.consumption.debitNpr);
    const creditNpr = new Dec(taken.consumption.creditNpr);
    if (debitNpr.isNegative() || creditNpr.isNegative()) return blocked(shell, 'malformed_history');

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

  private async resolveForwardConsumption(
    tx: DbTransaction,
    scope: TxScope,
    alloc: AllocationRow,
    debit: OpenItemRow,
    credit: OpenItemRow,
    allocEvent: PostingEventRow,
    knownReversal?: { id: string; eventId: string },
  ): Promise<
    { ok: true; consumption: AllocationConsumption } | { ok: false; cause: UnresolvedReason }
  > {
    const binding = validateAllocationEventPayload(allocEvent.payload, alloc, debit.currency);
    if (!binding.ok) return binding;

    const debitItem = toLegacyOpenItem(debit);
    const creditItem = toLegacyOpenItem(credit);

    if (binding.hasConsumption) {
      const parsed = consumptionForPosting(allocEvent.payload);
      if (!parsed.ok) return parsed;
      const rev = knownReversal ?? (await this.findReversalEvent(tx, scope, alloc.id));
      const journalCheck = await this.checkSingleAllocationJournals(
        tx,
        scope,
        alloc,
        allocEvent.id,
        debitItem,
        creditItem,
        rev,
        parsed.consumption,
      );
      if (journalCheck.status === 'error') return { ok: false, cause: journalCheck.cause };
      return { ok: true, consumption: parsed.consumption };
    }

    const rev = knownReversal ?? (await this.findReversalEvent(tx, scope, alloc.id));
    const postedCheck = await this.checkSingleAllocationJournals(
      tx,
      scope,
      alloc,
      allocEvent.id,
      debitItem,
      creditItem,
      rev,
    );
    if (postedCheck.status === 'error') return { ok: false, cause: postedCheck.cause };
    if (postedCheck.status === 'ok') return { ok: true, consumption: postedCheck.consumption };

    return this.resolveUnpostedLegacy(tx, scope, alloc, debitItem, creditItem);
  }

  private async findReversalEvent(
    tx: DbTransaction,
    scope: TxScope,
    originalAllocId: string,
  ): Promise<{ id: string; eventId: string } | undefined> {
    const [revRow] = await tx
      .select({ id: openItemAllocations.id })
      .from(openItemAllocations)
      .where(
        scoped(scope).where(
          openItemAllocations,
          eq(openItemAllocations.reversesAllocationId, originalAllocId),
        ),
      );
    if (!revRow) return undefined;
    const [revEvent] = await tx
      .select({ id: postingEvents.id })
      .from(postingEvents)
      .where(
        scoped(scope).where(
          postingEvents,
          and(
            eq(postingEvents.sourceType, 'allocation'),
            eq(postingEvents.sourceId, revRow.id),
            eq(postingEvents.event, 'allocation_reversed'),
          ),
        ),
      );
    return revEvent ? { id: revRow.id, eventId: revEvent.id } : undefined;
  }

  private async checkSingleAllocationJournals(
    tx: DbTransaction,
    scope: TxScope,
    alloc: AllocationRow,
    allocEventId: string,
    debitItem: LegacyOpenItem,
    creditItem: LegacyOpenItem,
    reversal?: { id: string; eventId: string },
    snapshot?: AllocationConsumption,
  ): Promise<AuthoritativeJournalResult> {
    const allocIds = reversal ? [alloc.id, reversal.id] : [alloc.id];
    const eventIds = reversal ? [allocEventId, reversal.eventId] : [allocEventId];
    const journalMap = await this.loadJournalsForAllocations(tx, scope, allocIds, eventIds);
    const forwardJournals = journalsMatching(journalMap, alloc.id, allocEventId);
    const revJournals = reversal ? journalsMatching(journalMap, reversal.id, reversal.eventId) : [];
    return extractAuthoritativeJournalTake({
      allocId: alloc.id,
      allocEventId,
      allocAmount: alloc.amount,
      debitItem,
      creditItem,
      journals: forwardJournals,
      ...(reversal ? { reversal: { ...reversal, journals: revJournals } } : {}),
      ...(snapshot ? { snapshot } : {}),
    });
  }

  private async resolveUnpostedLegacy(
    tx: DbTransaction,
    scope: TxScope,
    target: AllocationRow,
    debitItem: LegacyOpenItem,
    creditItem: LegacyOpenItem,
  ): Promise<
    { ok: true; consumption: AllocationConsumption } | { ok: false; cause: UnresolvedReason }
  > {
    const relatedAllocs = await tx
      .select()
      .from(openItemAllocations)
      .where(
        scoped(scope).where(
          openItemAllocations,
          or(
            inArray(openItemAllocations.debitItemId, [debitItem.id, creditItem.id]),
            inArray(openItemAllocations.creditItemId, [debitItem.id, creditItem.id]),
          ),
        ),
      )
      .limit(MAX_LEGACY_RELATED_ALLOCATIONS + 1);
    if (relatedAllocs.length > MAX_LEGACY_RELATED_ALLOCATIONS) {
      return { ok: false, cause: 'legacy_order_unproven' };
    }
    const allocIds = relatedAllocs.map((row) => row.id);
    if (allocIds.length === 0) return { ok: false, cause: 'malformed_history' };

    const itemIds = [
      ...new Set(relatedAllocs.flatMap((row) => [row.debitItemId, row.creditItemId])),
    ];
    const itemRows = await tx
      .select()
      .from(openItems)
      .where(scoped(scope).where(openItems, inArray(openItems.id, itemIds)));
    const eventRows = await tx
      .select()
      .from(postingEvents)
      .where(
        scoped(scope).where(
          postingEvents,
          and(
            eq(postingEvents.sourceType, 'allocation'),
            inArray(postingEvents.sourceId, allocIds),
          ),
        ),
      );
    const anchorResult = await tx.execute<AuditAnchorRow>(sql`
      SELECT
        a.id AS allocation_id,
        count(e.id)::int AS anchor_count,
        min(e.chain_month::text) AS chain_month,
        min(e.seq)::text AS seq,
        bool_and(
          e.before IS NULL
          AND e.tenant_id = a.tenant_id
          AND e.organization_id = a.organization_id
          AND e.entity_type = 'open_item_allocations'
          AND e.entity_id = a.id::text
          AND e.action = 'open_item_allocations.insert'
          AND e.after IS NOT NULL
          AND jsonb_typeof(e.after) = 'object'
          AND e.after->>'id' = a.id::text
          AND e.after->>'tenant_id' = a.tenant_id::text
          AND e.after->>'organization_id' = a.organization_id::text
          AND e.after->>'debit_item_id' = a.debit_item_id::text
          AND e.after->>'credit_item_id' = a.credit_item_id::text
          AND (e.after->>'reverses_allocation_id') IS NOT DISTINCT FROM a.reverses_allocation_id::text
          AND (e.after->>'amount') ~ '^-?(?:0|[1-9]\\d*)(?:\\.\\d+)?$'
          AND (e.after->>'amount')::numeric = a.amount
        ) AS anchor_valid
      FROM app.open_item_allocations a
      LEFT JOIN LATERAL audit.search_events(
        ${scope.tenantId}::uuid,
        ${scope.organizationId}::uuid,
        'open_item_allocations',
        a.id::text,
        NULL,
        'open_item_allocations.insert',
        NULL::timestamptz,
        NULL::timestamptz,
        NULL::bigint,
        NULL::bigint,
        2
      ) e ON true
      WHERE a.tenant_id = ${scope.tenantId}::uuid
        AND a.organization_id = ${scope.organizationId}::uuid
        AND a.id IN (${sql.join(
          allocIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      GROUP BY a.id`);

    const eventIds = eventRows.map((row) => row.id);
    const journalMap = await this.loadJournalsForAllocations(tx, scope, allocIds, eventIds);

    const itemById = new Map(itemRows.map((row) => [row.id, toLegacyOpenItem(row)]));
    const sourceTypeById = new Map(itemRows.map((row) => [row.id, row.sourceType]));
    const eventsBySourceId = new Map<string, PostingEventRow[]>();
    for (const evt of eventRows) {
      const list = eventsBySourceId.get(evt.sourceId) ?? [];
      list.push(evt);
      eventsBySourceId.set(evt.sourceId, list);
    }

    const anchorsById = new Map<string, LegacyAuditAnchor>();
    for (const anchor of anchorResult.rows) {
      anchorsById.set(anchor.allocation_id, {
        count: Number(anchor.anchor_count),
        valid: anchor.anchor_valid === true,
        chainMonth: anchor.chain_month,
        seq: anchor.seq,
      });
    }

    const reversalByOriginalId = new Map<string, AllocationRow>();
    for (const alloc of relatedAllocs) {
      if (alloc.reversesAllocationId !== null) {
        reversalByOriginalId.set(alloc.reversesAllocationId, alloc);
      }
    }

    const facts: LegacyAllocationFact[] = relatedAllocs.map((alloc) => {
      const events = eventsBySourceId.get(alloc.id) ?? [];
      const expectedEventName =
        alloc.reversesAllocationId === null ? 'allocation' : 'allocation_reversed';
      const matchingEvent =
        events.length === 1 && events[0]!.event === expectedEventName ? events[0]! : null;
      const dItem = itemById.get(alloc.debitItemId);
      const cItem = itemById.get(alloc.creditItemId);
      const dSource = sourceTypeById.get(alloc.debitItemId);
      const cSource = sourceTypeById.get(alloc.creditItemId);
      const isOffset =
        dSource !== undefined &&
        cSource !== undefined &&
        isOffsetAllocation({ sourceType: dSource }, { sourceType: cSource });

      let postedResult: AuthoritativeJournalResult = { status: 'none' };
      if (alloc.reversesAllocationId === null) {
        if (matchingEvent === null || dItem === undefined || cItem === undefined) {
          postedResult = { status: 'error', cause: 'malformed_history' };
        } else {
          const revRow = reversalByOriginalId.get(alloc.id);
          const revEvents = revRow ? (eventsBySourceId.get(revRow.id) ?? []) : [];
          const revEvent =
            revRow !== undefined &&
            revEvents.length === 1 &&
            revEvents[0]!.event === 'allocation_reversed'
              ? revEvents[0]!
              : undefined;
          const snapParsed = Object.prototype.hasOwnProperty.call(
            matchingEvent.payload ?? {},
            'consumption',
          )
            ? consumptionForPosting(matchingEvent.payload)
            : null;
          const snapshot = snapParsed?.ok ? snapParsed.consumption : undefined;
          postedResult = extractAuthoritativeJournalTake({
            allocId: alloc.id,
            allocEventId: matchingEvent.id,
            allocAmount: alloc.amount,
            debitItem: dItem,
            creditItem: cItem,
            journals: journalsMatching(journalMap, alloc.id, matchingEvent.id),
            ...(revRow && revEvent
              ? {
                  reversal: {
                    id: revRow.id,
                    eventId: revEvent.id,
                    journals: journalsMatching(journalMap, revRow.id, revEvent.id),
                  },
                }
              : {}),
            ...(snapshot ? { snapshot } : {}),
          });
        }
      } else if (matchingEvent === null) {
        postedResult = { status: 'error', cause: 'malformed_history' };
      }

      return {
        id: alloc.id,
        debitItemId: alloc.debitItemId,
        creditItemId: alloc.creditItemId,
        amount: alloc.amount,
        reversesAllocationId: alloc.reversesAllocationId,
        isOffset,
        event: matchingEvent ? { id: matchingEvent.id, payload: matchingEvent.payload } : null,
        auditAnchor: anchorsById.get(alloc.id) ?? {
          count: 0,
          valid: false,
          chainMonth: null,
          seq: null,
        },
        postedResult,
      };
    });

    return resolveLegacyAllocationTake({
      targetId: target.id,
      debitItem,
      creditItem,
      relatedAllocations: facts,
    });
  }

  private async loadJournalsForAllocations(
    tx: DbTransaction,
    scope: TxScope,
    allocIds: readonly string[],
    eventIds: readonly string[],
  ): Promise<PostedJournalFact[]> {
    if (allocIds.length === 0 && eventIds.length === 0) return [];
    const filter =
      allocIds.length > 0 && eventIds.length > 0
        ? or(
            and(eq(journals.sourceType, 'allocation'), inArray(journals.sourceId, [...allocIds])),
            inArray(journals.postingEventId, [...eventIds]),
          )
        : allocIds.length > 0
          ? and(eq(journals.sourceType, 'allocation'), inArray(journals.sourceId, [...allocIds]))
          : inArray(journals.postingEventId, [...eventIds]);
    const journalRows = await tx
      .select()
      .from(journals)
      .where(scoped(scope).where(journals, filter));
    if (journalRows.length === 0) return [];
    const lineRows = await tx
      .select()
      .from(journalLines)
      .where(
        scoped(scope).where(
          journalLines,
          inArray(
            journalLines.journalId,
            journalRows.map((j) => j.id),
          ),
        ),
      )
      .orderBy(asc(journalLines.lineNo));
    const linesByJournal = new Map<string, PostedJournalFact['lines'][number][]>();
    for (const line of lineRows) {
      const list = linesByJournal.get(line.journalId) ?? [];
      list.push({
        glAccountId: line.glAccountId,
        debitNpr: line.debitNpr,
        creditNpr: line.creditNpr,
        currency: line.currency,
        amount: line.amount,
        fxRate: line.fxRate,
        componentKey: line.componentKey,
        customerPartyId: line.customerPartyId,
        vendorPartyId: line.vendorPartyId,
        openItemId: line.openItemId,
      });
      linesByJournal.set(line.journalId, list);
    }
    return journalRows.map((j) => ({
      id: j.id,
      generation: j.generation,
      revision: j.revision,
      postingEventId: j.postingEventId,
      journalType: j.journalType,
      reversesJournalId: j.reversesJournalId,
      sourceType: j.sourceType,
      sourceId: j.sourceId,
      totalNpr: j.totalNpr,
      lines: linesByJournal.get(j.id) ?? [],
    }));
  }
}

function journalsMatching(
  allJournals: readonly PostedJournalFact[],
  allocId: string,
  eventId: string,
): PostedJournalFact[] {
  return allJournals.filter(
    (j) =>
      j.postingEventId === eventId || (j.sourceType === 'allocation' && j.sourceId === allocId),
  );
}

function toLegacyOpenItem(item: OpenItemRow): LegacyOpenItem {
  return {
    id: item.id,
    side: item.side,
    currency: item.currency,
    amount: item.amount,
    amountNpr: item.amountNpr,
    fxRate: item.fxRate,
    customerPartyId: item.customerPartyId,
    vendorPartyId: item.vendorPartyId,
  };
}

function parseExplicitConsumption(
  payload: unknown,
): { ok: true } | { ok: false; cause: UnresolvedReason } {
  const body = payload as Record<string, unknown>;
  try {
    const parsed = parseAllocationConsumption(body.consumption);
    if ('unresolved' in parsed) return { ok: false, cause: parsed.unresolved };
    return { ok: true };
  } catch {
    return { ok: false, cause: 'malformed_history' };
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
