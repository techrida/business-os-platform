import { expenseClaims, expensePaymentHandoffs, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { AdvancesService } from '../advances/travel-advances.service';
import { readHandoffs, toPayoutHandoff, type PayoutHandoff } from './handoff-rows';

export type { PayoutHandoff } from './handoff-rows';
export type AdvanceHandoffApplier = Pick<AdvancesService, 'applyHandoffDone'>;

export interface PayoutHandoffFilter {
  status?: readonly ('open' | 'picked' | 'done' | 'cancelled')[];
  kind?: readonly PayoutHandoff['kind'][];
  employeeId?: string;
}

const handoffNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Payment handoff not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const handoffAlreadyPicked = () =>
  conflict('handoff_already_picked', 'Another payout has already picked this handoff.');
const handoffCancelled = () => conflict('handoff_cancelled', 'This handoff was cancelled.');
const handoffReopenNotSupported = () =>
  conflict('handoff_reopen_not_supported', 'Only an expense reimbursement can be reopened.');
const handoffKindNotReady = () =>
  conflict('handoff_kind_not_ready', 'Advance handoffs cannot be completed yet.');

@Injectable()
export class ExpensePayoutPort {
  private advanceApplier: AdvanceHandoffApplier | null = null;

  constructor(private readonly audit: AuditService) {}

  registerAdvanceApplier(applier: AdvanceHandoffApplier): void {
    if (this.advanceApplier !== null) throw new Error('advance handoff applier already registered');
    this.advanceApplier = applier;
  }

  async listOpenHandoffs(
    tx: DbTransaction,
    scope: TxScope,
    filter?: PayoutHandoffFilter,
  ): Promise<PayoutHandoff[]> {
    const { rows } = await readHandoffs(tx, scope, {
      status: filter?.status ?? ['open', 'picked'],
      ...(filter?.kind === undefined ? {} : { kind: filter.kind }),
      ...(filter?.employeeId === undefined ? {} : { employeeId: filter.employeeId }),
    });
    return rows.reverse().map(toPayoutHandoff);
  }

  async getHandoff(tx: DbTransaction, scope: TxScope, handoffId: string): Promise<PayoutHandoff> {
    const handoff = await this.reload(tx, scope, handoffId);
    if (handoff === null) throw handoffNotFound();
    return handoff;
  }

  async markPicked(
    tx: DbTransaction,
    scope: TxScope,
    handoffId: string,
    financeRefId: string,
  ): Promise<PayoutHandoff> {
    const row = await this.lockHandoff(tx, scope, handoffId);
    if (row.status === 'cancelled') throw handoffCancelled();
    if (row.status === 'open') {
      await tx
        .update(expensePaymentHandoffs)
        .set({
          status: 'picked',
          financeRefId,
          pickedAt: new Date(),
          version: sql`${expensePaymentHandoffs.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, handoffId)),
        );
    } else if (row.financeRefId !== financeRefId) {
      throw handoffAlreadyPicked();
    }
    return this.reloadRequired(tx, scope, handoffId);
  }

  async markDone(
    tx: DbTransaction,
    scope: TxScope,
    handoffId: string,
    done: { reference: string; doneAt: Date },
  ): Promise<PayoutHandoff> {
    const reference = done.reference.trim();
    if (reference.length < 1 || reference.length > 200)
      throw new BadRequestException('A payment reference of 1 to 200 characters is required.');
    const row = await this.lockHandoff(tx, scope, handoffId);
    if (row.status === 'cancelled') throw handoffCancelled();
    if (row.kind !== 'expense_reimbursement' && this.advanceApplier === null)
      throw handoffKindNotReady();
    if (row.status === 'done') {
      if (row.financeReference !== reference)
        throw conflict('conflict', 'This handoff is already paid under another reference.');
      return this.reloadRequired(tx, scope, handoffId);
    }

    const claim =
      row.kind === 'expense_reimbursement' ? await this.lockClaim(tx, scope, row.sourceId) : null;
    if (row.kind === 'expense_reimbursement' && (claim === null || claim.status !== 'approved')) {
      throw conflict(
        'expense_claim_status_invalid',
        'The claim of this handoff is not waiting for payment.',
      );
    }
    await tx
      .update(expensePaymentHandoffs)
      .set({
        status: 'done',
        financeReference: reference,
        doneAt: done.doneAt,
        pickedAt: row.pickedAt ?? done.doneAt,
        version: sql`${expensePaymentHandoffs.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, handoffId)));
    const completed = await this.reloadRequired(tx, scope, handoffId);
    if (row.kind !== 'expense_reimbursement') {
      await this.advanceApplier!.applyHandoffDone(tx, scope, completed, done.doneAt);
    } else {
      await tx
        .update(expenseClaims)
        .set({
          status: 'paid',
          paidAt: done.doneAt,
          version: sql`${expenseClaims.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claim!.id)));
    }
    return this.reloadRequired(tx, scope, handoffId);
  }

  async release(tx: DbTransaction, scope: TxScope, handoffId: string): Promise<PayoutHandoff> {
    const row = await this.lockHandoff(tx, scope, handoffId);
    if (row.status === 'cancelled') throw handoffCancelled();
    if (row.status === 'done')
      throw conflict('conflict', 'This handoff is already paid; reopen it instead.');
    if (row.status === 'picked') {
      await tx
        .update(expensePaymentHandoffs)
        .set({
          status: 'open',
          financeRefId: null,
          pickedAt: null,
          version: sql`${expensePaymentHandoffs.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, handoffId)),
        );
    }
    return this.reloadRequired(tx, scope, handoffId);
  }

  async reopen(
    tx: DbTransaction,
    scope: TxScope,
    handoffId: string,
    reason: string,
  ): Promise<PayoutHandoff> {
    const why = reason.trim();
    if (why.length < 1 || why.length > 500)
      throw new BadRequestException('A reason of 1 to 500 characters is required.');
    const row = await this.lockHandoff(tx, scope, handoffId);
    if (row.kind !== 'expense_reimbursement') throw handoffReopenNotSupported();
    if (row.status === 'cancelled') throw handoffCancelled();
    if (row.status === 'picked')
      throw conflict('conflict', 'This handoff is not paid yet; release it instead.');
    if (row.status === 'done') {
      const claim = await this.lockClaim(tx, scope, row.sourceId);
      if (claim === null) throw conflict('not_found', 'The claim of this handoff was not found.');
      await tx
        .update(expensePaymentHandoffs)
        .set({
          status: 'open',
          financeRefId: null,
          financeReference: null,
          pickedAt: null,
          doneAt: null,
          reopenCount: sql`${expensePaymentHandoffs.reopenCount} + 1`,
          reopenReason: why,
          version: sql`${expensePaymentHandoffs.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, handoffId)),
        );
      if (claim.status === 'paid') {
        await tx
          .update(expenseClaims)
          .set({
            status: 'approved',
            paidAt: null,
            version: sql`${expenseClaims.version} + 1`,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claim.id)));
      }
      await this.audit.record(tx, {
        action: 'expense.handoff.reopened',
        entityType: 'expense_payment_handoffs',
        entityId: handoffId,
        meta: { reason: why },
      });
    }
    return this.reloadRequired(tx, scope, handoffId);
  }

  private async lockHandoff(tx: DbTransaction, scope: TxScope, handoffId: string) {
    const [row] = await tx
      .select()
      .from(expensePaymentHandoffs)
      .where(scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, handoffId)))
      .for('update');
    if (row === undefined) throw handoffNotFound();
    return row;
  }

  private async lockClaim(tx: DbTransaction, scope: TxScope, claimId: string) {
    const [row] = await tx
      .select()
      .from(expenseClaims)
      .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claimId)))
      .for('update');
    return row ?? null;
  }

  private async reload(
    tx: DbTransaction,
    scope: TxScope,
    handoffId: string,
  ): Promise<PayoutHandoff | null> {
    const { rows } = await readHandoffs(tx, scope, { ids: [handoffId] });
    return rows[0] === undefined ? null : toPayoutHandoff(rows[0]);
  }

  private async reloadRequired(
    tx: DbTransaction,
    scope: TxScope,
    handoffId: string,
  ): Promise<PayoutHandoff> {
    const handoff = await this.reload(tx, scope, handoffId);
    if (handoff === null) throw handoffNotFound();
    return handoff;
  }
}
