// LedgerService: the single writer of the AR/AP subledger (P3 plan U0-B; decisions A1, A8, A9, A13). Every
// method runs in the caller's transaction (from withTx), after the caller's own locks and before its outbox write
// (section 2 "Money commands", steps 3 and 6). Nothing here opens a transaction or commits.
//
// open_items, open_item_allocations and posting_events are append-only; replays insert with ON CONFLICT DO NOTHING
// and read the existing row back. Paid is never stored: open amounts come from the open_item_balances view.
// ledger-writers.test.ts keeps every other module from writing these tables.
import {
  openItemAllocations,
  openItemBalances,
  openItems,
  postingEvents,
  type POSTING_EVENT_SOURCE_TYPES,
} from '@bos/db';
import {
  PostingEventV2Schema,
  type PostingEventV2,
  postingEventType,
  YEAR_CLOSE_EVENT_TYPES,
} from '@bos/contracts';
import { allocationFx, Dec } from '@bos/money-rules';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

import type { Actor, DbTransaction, TxScope } from '../../platform/db/tx';
import { LedgerError } from './ledger-error';
import { type LockRank, type LockStep, LockOrderError, planLocks } from './lock-order';
import { PeriodGuard, type PeriodDecision, type PeriodGuardOptions } from './period-guard';
import type { PostingEvent } from './posting-events';
import { assertPostingFx, assertRegisteredPosting } from './posting-registry';
import {
  parseAllocationConsumption,
  reverseAllocationNpr,
  validateAllocationEventPayload,
  validateReversalEventPayload,
  type AllocationConsumption,
} from '../gl/loaders/allocation-npr';

export type OpenItem = typeof openItems.$inferSelect;
export type OpenItemAllocation = typeof openItemAllocations.$inferSelect;
export type PostingEventRow = typeof postingEvents.$inferSelect;
export type PostingEventSourceType = (typeof POSTING_EVENT_SOURCE_TYPES)[number];

export { LEDGER_ERROR_CODES, LedgerError, type LedgerErrorCode } from './ledger-error';

export interface OpenItemInput {
  side: OpenItem['side'];
  direction: OpenItem['direction'];
  /** The customer (receivable side) or vendor (payable side) party; it lands in the matching column (A9). */
  partyId: string;
  sourceType: OpenItem['sourceType'];
  sourceId: string;
  currency: OpenItem['currency'];
  /** Positive, in the document currency, at most 2 decimals. */
  amount: string;
  amountNpr: string;
  /** NPR per unit of currency; '1' for NPR. */
  fxRate: string;
  fxSource?: string | null;
  fxDate?: string | null;
  documentDate: string;
  dueDate?: string | null;
  /** The Kathmandu day that decides the period (names/finance/keys.md section 7a). Checked by PeriodGuard. */
  accountingDate: string;
}

export interface AllocateInput {
  debitItemId: string;
  creditItemId: string;
  /** Positive, at most 2 decimals, in the items' shared currency. */
  amount: string;
  /** The Kathmandu day that decides the period (names/finance/keys.md section 7a). Checked by PeriodGuard. */
  accountingDate: string;
}

export interface ReverseAllocationInput {
  allocationId: string;
  reason: string;
  /** The Kathmandu day that decides the period (names/finance/keys.md section 7a). Checked by PeriodGuard. */
  accountingDate: string;
}

export interface RecordEventInput {
  sourceType: PostingEventSourceType;
  sourceId: string;
  event: PostingEvent;
  payload?: Record<string, unknown>;
  /** The Kathmandu day that decides the period (names/finance/keys.md section 7a). Checked by PeriodGuard. */
  accountingDate: string;
}

/** One step of lockForMoneyCommand. `table` is required except for open_item (it defaults to open_items). */
export interface MoneyLockStep extends LockStep {
  table?: PgTable;
}

/** created_by is a uuid FK to app.users; a system or seed actor is recorded as NULL. */
function createdBy(actor: Actor): string | null {
  return actor.kind === 'user' ? actor.id : null;
}

function positiveMoney(amount: string, what: string): string {
  let value: Decimal;
  try {
    value = new Decimal(amount);
  } catch {
    throw new LedgerError('INVALID_AMOUNT', `${what} is not a number`);
  }
  if (!value.isFinite() || value.lte(0) || value.decimalPlaces() > 2) {
    throw new LedgerError('INVALID_AMOUNT', `${what} must be positive with at most 2 decimals`);
  }
  return value.toFixed(2);
}

function sameMoney(a: string, b: string): boolean {
  return new Decimal(a).eq(new Decimal(b));
}

@Injectable()
export class LedgerService {
  constructor(@Optional() private readonly periods: PeriodGuard = new PeriodGuard()) {}

  /**
   * The period check alone, for a command that must check before it takes the number series (the series is the last
   * row lock). Takes the period row FOR SHARE. Throws PERIOD_CLOSED.
   */
  async resolvePeriod(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    accountingDate: string,
  ): Promise<PeriodDecision> {
    return this.periods.resolve(tx, scope, actor, accountingDate);
  }

  /**
   * Opens the item a source document leaves owed. Idempotent per (source_type, source_id): a replay with the same
   * side, direction, party, currency and amount returns the existing row (`created: false`) without checking the
   * period; a replay that differs throws OPEN_ITEM_CONFLICT. A new item checks the period of input.accountingDate.
   */
  async openItem(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: OpenItemInput,
  ): Promise<{ item: OpenItem; created: boolean }> {
    const amount = positiveMoney(input.amount, 'amount');
    const existing = await this.openItemBySource(tx, scope, input);
    if (existing) return this.replayedOpenItem(existing, input, amount);
    await this.periods.resolve(
      tx,
      scope,
      actor,
      input.accountingDate,
      input.sourceType === 'opening_receivable' || input.sourceType === 'opening_payable'
        ? { opening: true }
        : undefined,
    );
    const receivable = input.side === 'receivable';
    const [inserted] = await tx
      .insert(openItems)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        side: input.side,
        direction: input.direction,
        customerPartyId: receivable ? input.partyId : null,
        vendorPartyId: receivable ? null : input.partyId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        currency: input.currency,
        amount,
        amountNpr: input.amountNpr,
        fxRate: input.fxRate,
        fxSource: input.fxSource ?? null,
        fxDate: input.fxDate ?? null,
        documentDate: input.documentDate,
        dueDate: input.dueDate ?? null,
        createdBy: createdBy(actor),
      })
      .onConflictDoNothing({
        target: [
          openItems.tenantId,
          openItems.organizationId,
          openItems.sourceType,
          openItems.sourceId,
        ],
      })
      .returning();
    if (inserted) return { item: inserted, created: true };

    const raced = await this.openItemBySource(tx, scope, input);
    if (!raced) {
      throw new Error(
        `open item for ${input.sourceType} ${input.sourceId} conflicted but cannot be read`,
      );
    }
    return this.replayedOpenItem(raced, input, amount);
  }

  /**
   * Allocates a credit item against a debit item of the same side, party and currency. Locks both items in
   * ascending id order, then rechecks their open amounts in a fresh statement (READ COMMITTED: it sees what a
   * concurrent allocator committed while this one waited), so a loser gets OVER_ALLOCATION here instead of the
   * cap trigger's check_violation at commit. Records the `allocation` posting event keyed by the new row.
   */
  async allocate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: AllocateInput,
  ): Promise<OpenItemAllocation> {
    const amount = positiveMoney(input.amount, 'allocation amount');
    if (input.debitItemId === input.creditItemId) {
      throw new LedgerError('MISMATCHED_ITEMS', 'an item cannot be allocated against itself');
    }
    await this.lockOpenItems(tx, scope, [input.debitItemId, input.creditItemId]);
    const balances = await this.balances(tx, scope, [input.debitItemId, input.creditItemId]);
    const debit = balances.get(input.debitItemId);
    const credit = balances.get(input.creditItemId);
    if (!debit || !credit) {
      throw new LedgerError('OPEN_ITEM_NOT_FOUND', 'open item not found');
    }
    if (
      debit.direction !== 'debit' ||
      credit.direction !== 'credit' ||
      debit.side !== credit.side ||
      debit.customerPartyId !== credit.customerPartyId ||
      debit.vendorPartyId !== credit.vendorPartyId ||
      debit.currency !== credit.currency
    ) {
      throw new LedgerError(
        'MISMATCHED_ITEMS',
        'allocation needs a debit and a credit item of the same side, party and currency',
        { debitItemId: debit.openItemId, creditItemId: credit.openItemId },
      );
    }
    const wanted = new Decimal(amount);
    if (wanted.gt(debit.openAmount) || wanted.gt(credit.openAmount)) {
      throw new LedgerError('OVER_ALLOCATION', 'the allocation exceeds an open amount', {
        amount,
        debitOpenAmount: debit.openAmount,
        creditOpenAmount: credit.openAmount,
      });
    }
    const consumption = await this.allocationConsumption(tx, scope, debit, credit, amount);
    const decision = await this.periods.resolve(tx, scope, actor, input.accountingDate);

    const [allocation] = await tx
      .insert(openItemAllocations)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        debitItemId: input.debitItemId,
        creditItemId: input.creditItemId,
        amount,
        createdBy: createdBy(actor),
      })
      .returning();
    if (!allocation) throw new Error('allocation insert returned no row');
    await this.recordEvent(tx, scope, actor, {
      sourceType: 'allocation',
      sourceId: allocation.id,
      event: 'allocation',
      payload: {
        debitItemId: allocation.debitItemId,
        creditItemId: allocation.creditItemId,
        amount: allocation.amount,
        currency: debit.currency,
        consumption,
      },
      accountingDate: decision.accountingDate,
    });
    return allocation;
  }

  /**
   * Reverses one forward allocation with an exactly negated row that names it and a reason. Locks both items in
   * ascending id order, then returns the existing reversal if one was already recorded (`created: false`) before
   * checking the period. A new reversal checks the period of input.accountingDate. Records the `allocation_reversed`
   * posting event keyed by the reversal row.
   */
  async reverseAllocation(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: ReverseAllocationInput,
  ): Promise<{ allocation: OpenItemAllocation; created: boolean }> {
    const reason = input.reason.trim();
    if (reason === '') throw new LedgerError('REASON_REQUIRED', 'a reversal needs a reason');
    const original = await this.allocationById(tx, scope, input.allocationId);
    if (!original) throw new LedgerError('ALLOCATION_NOT_FOUND', 'allocation not found');
    if (original.reversesAllocationId !== null) {
      throw new LedgerError('ALLOCATION_NOT_REVERSIBLE', 'a reversal cannot itself be reversed');
    }
    await this.lockOpenItems(tx, scope, [original.debitItemId, original.creditItemId]);
    const existing = await this.reversalOf(tx, scope, original.id);
    if (existing) return { allocation: existing, created: false };
    const originalEvent = await this.postingEventOf(tx, scope, {
      sourceType: 'allocation',
      sourceId: original.id,
      event: 'allocation',
      accountingDate: input.accountingDate,
    });
    const originalItems = await this.balances(tx, scope, [original.debitItemId]);
    const originalCurrency = originalItems.get(original.debitItemId)?.currency;
    const parentConsumption = originalEvent
      ? originalCurrency
        ? this.eventConsumption(
            originalEvent.payload,
            original,
            originalEvent.event,
            originalCurrency,
          )
        : null
      : null;
    const parentPayload =
      originalEvent?.payload !== null && typeof originalEvent?.payload === 'object'
        ? originalEvent.payload
        : null;
    const consumption = parentConsumption
      ? reverseAllocationNpr(parentConsumption)
      : !originalEvent ||
          (parentPayload !== null &&
            Object.prototype.hasOwnProperty.call(parentPayload, 'consumption'))
        ? { v: 1 as const, unresolved: 'legacy_order_unproven' as const }
        : undefined;
    const decision = await this.periods.resolve(tx, scope, actor, input.accountingDate);

    const [inserted] = await tx
      .insert(openItemAllocations)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        debitItemId: original.debitItemId,
        creditItemId: original.creditItemId,
        amount: new Decimal(original.amount).neg().toFixed(2),
        reversesAllocationId: original.id,
        reason,
        createdBy: createdBy(actor),
      })
      .onConflictDoNothing({
        target: [openItemAllocations.tenantId, openItemAllocations.reversesAllocationId],
      })
      .returning();
    if (!inserted) {
      const raced = await this.reversalOf(tx, scope, original.id);
      if (!raced) throw new Error(`reversal of ${original.id} conflicted but cannot be read`);
      return { allocation: raced, created: false };
    }
    await this.recordEvent(tx, scope, actor, {
      sourceType: 'allocation',
      sourceId: inserted.id,
      event: 'allocation_reversed',
      payload: {
        reversesAllocationId: original.id,
        debitItemId: inserted.debitItemId,
        creditItemId: inserted.creditItemId,
        amount: inserted.amount,
        reason,
        ...(consumption ? { consumption } : {}),
      },
      accountingDate: decision.accountingDate,
    });
    return { allocation: inserted, created: true };
  }

  /**
   * Records a business event once per (source_type, source_id, event). Checks the period of input.accountingDate
   * (PeriodGuard) and stores the date it returns. A replay returns the stored row (`created: false`) with its
   * original accounting date and payload, without checking the period again.
   */
  async recordEvent(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: RecordEventInput,
  ): Promise<{ event: PostingEventRow; created: boolean; accountingDate: string }> {
    const existing = await this.postingEventOf(tx, scope, input);
    if (existing) {
      return {
        event: existing,
        created: false,
        accountingDate: existing.accountingDate ?? input.accountingDate,
      };
    }
    const decision = await this.periods.resolve(tx, scope, actor, input.accountingDate);
    const [inserted] = await tx
      .insert(postingEvents)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        event: input.event,
        payload: input.payload ?? {},
        createdBy: createdBy(actor),
        accountingDate: decision.accountingDate,
      })
      .onConflictDoNothing({
        target: [
          postingEvents.tenantId,
          postingEvents.organizationId,
          postingEvents.sourceType,
          postingEvents.sourceId,
          postingEvents.event,
        ],
      })
      .returning();
    if (inserted) {
      return { event: inserted, created: true, accountingDate: decision.accountingDate };
    }
    const raced = await this.postingEventOf(tx, scope, input);
    if (!raced) throw new Error(`posting event ${input.event} conflicted but cannot be read`);
    return {
      event: raced,
      created: false,
      accountingDate: raced.accountingDate ?? decision.accountingDate,
    };
  }

  /**
   * Records a posting event (schema_version 2) once per (source_type, source_id, event). Checks the event against the
   * registry of @bos/contracts and the period of its accounting date. A replay returns the stored row (created: false)
   * without checking the period again. The stored accounting_date column, not payload.accountingDate, is the date
   * the books use.
   */
  async recordPosting(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    event: PostingEventV2,
    options: PeriodGuardOptions = {},
  ): Promise<{ event: PostingEventRow; created: boolean; accountingDate: string }> {
    const parsed = PostingEventV2Schema.safeParse(event);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues
          .map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message))
          .join('; '),
      );
    }
    const input = parsed.data;
    assertRegisteredPosting(input);
    assertPostingFx(input);
    // R-70 A: only the original's declared reversal type may reverse it. Checked before the replay
    // lookup, so a replay that names an original of another type is refused too.
    if (
      input.reverses &&
      postingEventType(input.reverses.eventType)?.reversedBy !== input.eventType
    ) {
      throw new LedgerError(
        'posting_components_invalid',
        `${input.eventType} does not reverse ${input.reverses.eventType}`,
        { eventType: input.eventType },
      );
    }

    const stored = async (): Promise<PostingEventRow | undefined> => {
      const [row] = await tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, scope.tenantId),
            eq(postingEvents.organizationId, scope.organizationId),
            eq(postingEvents.sourceType, input.sourceType),
            eq(postingEvents.sourceId, input.sourceId),
            eq(postingEvents.event, input.eventType),
          ),
        );
      return row;
    };
    const replayed = await stored();
    if (replayed) {
      return {
        event: replayed,
        created: false,
        accountingDate: replayed.accountingDate ?? input.accountingDate,
      };
    }

    let reversesEventId: string | null = null;
    if (input.reverses) {
      const { reverses } = input;
      const [original] = await tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, scope.tenantId),
            eq(postingEvents.organizationId, scope.organizationId),
            eq(postingEvents.sourceType, reverses.sourceType),
            eq(postingEvents.sourceId, reverses.sourceId),
            eq(postingEvents.event, reverses.eventType),
          ),
        );
      if (!original) {
        throw new LedgerError('posting_original_missing', 'the event to reverse was not found', {
          eventType: reverses.eventType,
          sourceId: reverses.sourceId,
        });
      }
      const [reversal] = await tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, scope.tenantId),
            eq(postingEvents.organizationId, scope.organizationId),
            eq(postingEvents.reversesEventId, original.id),
          ),
        )
        .limit(1);
      if (reversal) {
        throw new LedgerError('posting_already_reversed', 'this event is already reversed', {
          originalEventId: original.id,
        });
      }
      reversesEventId = original.id;
    }

    // The year end is dated the last day of a year whose months are all hard closed; trigger J4 lets its
    // 'closing' journal in, so the period check does not apply (F25).
    const decision = (YEAR_CLOSE_EVENT_TYPES as readonly string[]).includes(input.eventType)
      ? { accountingDate: input.accountingDate }
      : await this.periods.resolve(tx, scope, actor, input.accountingDate, options);

    let inserted: PostingEventRow | undefined;
    try {
      [inserted] = await tx
        .insert(postingEvents)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          event: input.eventType,
          payload: input,
          createdBy: createdBy(actor),
          schemaVersion: 2,
          accountingDate: decision.accountingDate,
          reversesEventId,
        })
        .onConflictDoNothing({
          target: [
            postingEvents.tenantId,
            postingEvents.organizationId,
            postingEvents.sourceType,
            postingEvents.sourceId,
            postingEvents.event,
          ],
        })
        .returning();
    } catch (error) {
      const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
      if (
        reversesEventId !== null &&
        pg?.code === '23505' &&
        pg.constraint === 'posting_events_tenant_reverses_unique'
      ) {
        throw new LedgerError('posting_already_reversed', 'this event is already reversed', {
          originalEventId: reversesEventId,
        });
      }
      throw error;
    }
    if (inserted) {
      return { event: inserted, created: true, accountingDate: decision.accountingDate };
    }

    const existing = await stored();
    if (!existing) {
      throw new Error(`posting event ${input.eventType} conflicted but cannot be read`);
    }
    return {
      event: existing,
      created: false,
      accountingDate: existing.accountingDate ?? decision.accountingDate,
    };
  }

  /** Open amount (decimal string) of each id found in this entity. An unknown id is absent, never 0. */
  async openAmounts(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const balances = await this.balances(tx, scope, ids);
    return new Map([...balances].map(([id, row]) => [id, row.openAmount]));
  }

  /**
   * Takes the row locks of a money command in the documented order (lock-order.ts): each step's rows in
   * ascending id order with SELECT ... FOR UPDATE, one table per step. Throws LockOrderError on a step out of
   * order. Returns the ids actually locked per rank; an id missing from the result does not exist in this entity.
   */
  async lockForMoneyCommand(
    tx: DbTransaction,
    scope: TxScope,
    steps: readonly MoneyLockStep[],
  ): Promise<Partial<Record<LockRank, string[]>>> {
    const tables = new Map<LockRank, PgTable>();
    for (const step of steps) {
      const table = step.table ?? (step.rank === 'open_item' ? openItems : undefined);
      if (!table) throw new LockOrderError(`lock step ${step.rank} needs its table`);
      tables.set(step.rank, table);
    }
    const locked: Partial<Record<LockRank, string[]>> = {};
    for (const step of planLocks(steps)) {
      const table = tables.get(step.rank);
      if (!table) throw new LockOrderError(`lock step ${step.rank} needs its table`);
      const ids = sql.join(
        step.ids.map((id) => sql`${id}`),
        sql`, `,
      );
      const result = await tx.execute<{ id: string }>(
        sql`SELECT "id" FROM ${table}
            WHERE "tenant_id" = ${scope.tenantId} AND "organization_id" = ${scope.organizationId}
              AND "id" IN (${ids})
            ORDER BY "id" FOR UPDATE`,
      );
      locked[step.rank] = result.rows.map((row) => row.id);
    }
    return locked;
  }

  private async lockOpenItems(tx: DbTransaction, scope: TxScope, ids: string[]): Promise<void> {
    const locked = await this.lockForMoneyCommand(tx, scope, [{ rank: 'open_item', ids }]);
    if ((locked.open_item ?? []).length !== new Set(ids).size) {
      throw new LedgerError('OPEN_ITEM_NOT_FOUND', 'open item not found');
    }
  }

  /** Freeze each item's exact remaining NPR under the already-held open-item locks. */
  private async allocationConsumption(
    tx: DbTransaction,
    scope: TxScope,
    debit: typeof openItemBalances.$inferSelect,
    credit: typeof openItemBalances.$inferSelect,
    amount: string,
  ): Promise<AllocationConsumption | { v: 1; unresolved: 'legacy_order_unproven' }> {
    const itemIds = [...new Set([debit.openItemId, credit.openItemId])];
    const [items, allocations] = await Promise.all([
      tx
        .select()
        .from(openItems)
        .where(
          and(
            eq(openItems.tenantId, scope.tenantId),
            eq(openItems.organizationId, scope.organizationId),
            inArray(openItems.id, itemIds),
          ),
        ),
      tx
        .select()
        .from(openItemAllocations)
        .where(
          and(
            eq(openItemAllocations.tenantId, scope.tenantId),
            eq(openItemAllocations.organizationId, scope.organizationId),
            sql`(${openItemAllocations.debitItemId} IN (${sql.join(
              itemIds.map((id) => sql`${id}`),
              sql`, `,
            )})
              OR ${openItemAllocations.creditItemId} IN (${sql.join(
                itemIds.map((id) => sql`${id}`),
                sql`, `,
              )}))`,
          ),
        ),
    ]);
    if (items.length !== itemIds.length) return { v: 1, unresolved: 'legacy_order_unproven' };
    if (allocations.length === 0) {
      const itemRows = new Map(items.map((item) => [item.id, item]));
      const debitItem = itemRows.get(debit.openItemId)!;
      const creditItem = itemRows.get(credit.openItemId)!;
      const fx = allocationFx(new Dec(amount), debitItem.fxRate, creditItem.fxRate, {
        item: { amount: new Dec(debit.openAmount), npr: new Dec(debitItem.amountNpr) },
        payment: { amount: new Dec(credit.openAmount), npr: new Dec(creditItem.amountNpr) },
      });
      return { v: 1, debitNpr: fx.arCredit.toFixed(2), creditNpr: fx.advanceDebit.toFixed(2) };
    }

    const sourceIds = [...new Set(allocations.map((row) => row.id))];
    const events = await tx
      .select()
      .from(postingEvents)
      .where(
        and(
          eq(postingEvents.tenantId, scope.tenantId),
          eq(postingEvents.organizationId, scope.organizationId),
          eq(postingEvents.sourceType, 'allocation'),
          inArray(postingEvents.sourceId, sourceIds),
        ),
      );
    const eventByKey = new Map(events.map((event) => [`${event.sourceId}:${event.event}`, event]));
    const itemById = new Map(items.map((item) => [item.id, item]));
    const snapshots = new Map<string, AllocationConsumption>();
    for (const row of allocations) {
      const eventType = row.reversesAllocationId === null ? 'allocation' : 'allocation_reversed';
      const event = eventByKey.get(`${row.id}:${eventType}`);
      const currency =
        itemById.get(row.debitItemId)?.currency ?? itemById.get(row.creditItemId)?.currency;
      if (!event || !currency) return { v: 1, unresolved: 'legacy_order_unproven' };
      const snapshot = this.eventConsumption(event.payload, row, eventType, currency);
      if (!snapshot) return { v: 1, unresolved: 'legacy_order_unproven' };
      snapshots.set(row.id, snapshot);
    }
    for (const row of allocations) {
      if (row.reversesAllocationId === null) continue;
      const parent = snapshots.get(row.reversesAllocationId);
      const reversal = snapshots.get(row.id);
      if (!parent || !reversal) return { v: 1, unresolved: 'legacy_order_unproven' };
      const exact = reverseAllocationNpr(parent);
      if (exact.debitNpr !== reversal.debitNpr || exact.creditNpr !== reversal.creditNpr) {
        return { v: 1, unresolved: 'legacy_order_unproven' };
      }
    }

    const nprRemaining = (itemId: string): Dec | null => {
      const item = itemById.get(itemId);
      if (!item) return null;
      let remaining = new Dec(item.amountNpr);
      for (const row of allocations) {
        if (row.debitItemId !== itemId && row.creditItemId !== itemId) continue;
        const snapshot = snapshots.get(row.id);
        if (!snapshot) return null;
        remaining = remaining.minus(
          row.debitItemId === itemId ? snapshot.debitNpr : snapshot.creditNpr,
        );
      }
      return remaining.isNegative() || remaining.gt(item.amountNpr) ? null : remaining;
    };
    const debitItem = itemById.get(debit.openItemId)!;
    const creditItem = itemById.get(credit.openItemId)!;
    const debitNpr = nprRemaining(debit.openItemId);
    const creditNpr = nprRemaining(credit.openItemId);
    if (
      !debitNpr ||
      !creditNpr ||
      (new Dec(debit.openAmount).isZero() && !debitNpr.isZero()) ||
      (new Dec(credit.openAmount).isZero() && !creditNpr.isZero())
    ) {
      return { v: 1, unresolved: 'legacy_order_unproven' };
    }
    const fx = allocationFx(new Dec(amount), debitItem.fxRate, creditItem.fxRate, {
      item: { amount: new Dec(debit.openAmount), npr: debitNpr },
      payment: { amount: new Dec(credit.openAmount), npr: creditNpr },
    });
    return { v: 1, debitNpr: fx.arCredit.toFixed(2), creditNpr: fx.advanceDebit.toFixed(2) };
  }

  private eventConsumption(
    payload: unknown,
    allocation: OpenItemAllocation,
    event: string,
    currency: string,
  ): AllocationConsumption | null {
    const valid =
      event === 'allocation'
        ? allocation.reversesAllocationId === null
          ? validateAllocationEventPayload(payload, allocation, currency)
          : null
        : allocation.reversesAllocationId !== null
          ? validateReversalEventPayload(
              payload,
              allocation as OpenItemAllocation & { reversesAllocationId: string },
              currency,
            )
          : null;
    if (!valid?.ok || !valid.hasConsumption) return null;
    try {
      const parsed = parseAllocationConsumption((payload as Record<string, unknown>).consumption);
      if ('unresolved' in parsed) return null;
      const debitNpr = new Dec(parsed.debitNpr);
      const creditNpr = new Dec(parsed.creditNpr);
      if (
        (event === 'allocation' && (debitNpr.lt(0) || creditNpr.lt(0))) ||
        (event === 'allocation_reversed' && (debitNpr.gt(0) || creditNpr.gt(0)))
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private async balances(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, typeof openItemBalances.$inferSelect>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select()
      .from(openItemBalances)
      .where(
        and(
          eq(openItemBalances.tenantId, scope.tenantId),
          eq(openItemBalances.organizationId, scope.organizationId),
          inArray(openItemBalances.openItemId, [...ids]),
        ),
      );
    return new Map(rows.map((row) => [row.openItemId, row]));
  }

  private async allocationById(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<OpenItemAllocation | undefined> {
    const [row] = await tx
      .select()
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.id, id),
        ),
      );
    return row;
  }

  /** The entity's open item of this source, or undefined. Scoped to the tenant and organization. */
  private async openItemBySource(
    tx: DbTransaction,
    scope: TxScope,
    input: OpenItemInput,
  ): Promise<OpenItem | undefined> {
    const [row] = await tx
      .select()
      .from(openItems)
      .where(
        and(
          eq(openItems.tenantId, scope.tenantId),
          eq(openItems.organizationId, scope.organizationId),
          eq(openItems.sourceType, input.sourceType),
          eq(openItems.sourceId, input.sourceId),
        ),
      );
    return row;
  }

  /** The replay of openItem: same identity and amount, else OPEN_ITEM_CONFLICT. Never checks the period. */
  private replayedOpenItem(
    existing: OpenItem,
    input: OpenItemInput,
    amount: string,
  ): { item: OpenItem; created: boolean } {
    const existingParty = existing.customerPartyId ?? existing.vendorPartyId;
    if (
      existing.side !== input.side ||
      existing.direction !== input.direction ||
      existingParty !== input.partyId ||
      existing.currency !== input.currency ||
      !sameMoney(existing.amount, amount)
    ) {
      throw new LedgerError(
        'OPEN_ITEM_CONFLICT',
        `${input.sourceType} ${input.sourceId} already has an open item with a different side, direction, party, currency or amount`,
        { openItemId: existing.id },
      );
    }
    return { item: existing, created: false };
  }

  /** The existing reversal of this allocation, or undefined. Scoped to the tenant and organization. */
  private async reversalOf(
    tx: DbTransaction,
    scope: TxScope,
    allocationId: string,
  ): Promise<OpenItemAllocation | undefined> {
    const [row] = await tx
      .select()
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          eq(openItemAllocations.reversesAllocationId, allocationId),
        ),
      );
    return row;
  }

  /** The entity's posting event of this source and event type, or undefined. */
  private async postingEventOf(
    tx: DbTransaction,
    scope: TxScope,
    input: RecordEventInput,
  ): Promise<PostingEventRow | undefined> {
    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(
        and(
          eq(postingEvents.tenantId, scope.tenantId),
          eq(postingEvents.organizationId, scope.organizationId),
          eq(postingEvents.sourceType, input.sourceType),
          eq(postingEvents.sourceId, input.sourceId),
          eq(postingEvents.event, input.event),
        ),
      );
    return row;
  }
}
