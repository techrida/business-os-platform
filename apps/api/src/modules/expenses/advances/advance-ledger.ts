import type { AdvanceLedgerEntryKind, AdvanceLedgerSourceType } from '@bos/contracts';
import { advanceLedgerEntries, expensePaymentHandoffs, scoped, travelAdvances } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { ADVANCE_COLLECT_KINDS } from './travel-advances.rules';

export interface LedgerWrite {
  advanceId: string;
  entryKind: AdvanceLedgerEntryKind;
  amountNpr: string;
  sourceType: AdvanceLedgerSourceType;
  sourceId: string;
  entryDate: string;
  note?: string | null;
  createdBy?: string | null;
  id?: string;
}

export async function writeLedgerEntry(
  tx: DbTransaction,
  scope: TxScope,
  write: LedgerWrite,
): Promise<typeof advanceLedgerEntries.$inferSelect | null> {
  const [entry] = await tx
    .insert(advanceLedgerEntries)
    .values({
      ...(write.id === undefined ? {} : { id: write.id }),
      ...scope,
      advanceId: write.advanceId,
      entryKind: write.entryKind,
      amountNpr: write.amountNpr,
      sourceType: write.sourceType,
      sourceId: write.sourceId,
      entryDate: write.entryDate,
      note: write.note ?? null,
      createdBy: write.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [
        advanceLedgerEntries.tenantId,
        advanceLedgerEntries.organizationId,
        advanceLedgerEntries.sourceType,
        advanceLedgerEntries.sourceId,
        advanceLedgerEntries.entryKind,
      ],
    })
    .returning();
  return entry ?? null;
}

export async function outstandingForAdvance(
  tx: DbTransaction,
  scope: TxScope,
  advanceId: string,
): Promise<string> {
  const [total] = await tx
    .select({
      amount: sql<string>`coalesce(sum(${advanceLedgerEntries.amountNpr}), 0)::numeric(18, 2)::text`,
    })
    .from(advanceLedgerEntries)
    .where(
      scoped(scope).where(advanceLedgerEntries, eq(advanceLedgerEntries.advanceId, advanceId)),
    );
  return total?.amount ?? '0.00';
}

export async function lockAdvance(
  tx: DbTransaction,
  scope: TxScope,
  advanceId: string,
): Promise<{ row: typeof travelAdvances.$inferSelect; outstandingNpr: string } | null> {
  const [row] = await tx
    .select()
    .from(travelAdvances)
    .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, advanceId)))
    .for('update');
  if (row === undefined) return null;
  return { row, outstandingNpr: await outstandingForAdvance(tx, scope, advanceId) };
}

/** Move a zero-balance disbursed advance to settled and cancel unpicked collection handoffs. */
export async function settleIfCleared(
  tx: DbTransaction,
  scope: TxScope,
  advanceId: string,
  now: Date,
): Promise<boolean> {
  const locked = await lockAdvance(tx, scope, advanceId);
  if (
    locked === null ||
    locked.row.status !== 'disbursed' ||
    !new Dec(locked.outstandingNpr).isZero()
  )
    return false;
  await tx
    .update(travelAdvances)
    .set({
      status: 'settled',
      settledAt: now,
      version: sql`${travelAdvances.version} + 1`,
      updatedAt: now,
    })
    .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, advanceId)));
  await tx
    .update(expensePaymentHandoffs)
    .set({
      status: 'cancelled',
      cancelledAt: now,
      version: sql`${expensePaymentHandoffs.version} + 1`,
      updatedAt: now,
    })
    .where(
      scoped(scope).where(
        expensePaymentHandoffs,
        and(
          eq(expensePaymentHandoffs.sourceType, 'travel_advance'),
          eq(expensePaymentHandoffs.sourceId, advanceId),
          inArray(expensePaymentHandoffs.kind, [...ADVANCE_COLLECT_KINDS]),
          eq(expensePaymentHandoffs.status, 'open'),
        ),
      ),
    );
  return true;
}
