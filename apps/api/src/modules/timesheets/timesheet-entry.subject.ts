// The timesheet_entry approval subject (US-211, D-P5-07, D-P5-11): what each decision on an entry's approval request
// does to the entry. Every hook runs in the deciding transaction (ApprovalsService.act, whichever route decided:
// the inbox or the bulk endpoint), so the approval and the entry commit or roll back together; an entry that is
// not at the stage the decision is about is refused (409) rather than skipped.
// - stage 1 (line manager) approved: submitted -> line_manager_approved, with the decider and time of the step;
// - final approval: line_manager_approved -> approved, with the final step's decider and time, and the rate card
//   row in force on the work date frozen onto the entry with its cost and billable figures (decimal.js, rounded
//   half up to 2 places as Postgres round() does for these positive amounts). No rate in force: a clean 409 that
//   tells the approver Finance must add one, and the whole decision rolls back;
// - returned / rejected: the status and the approver's comment as decision_reason.
// The DB guard (timesheet_entries_guard, 0227) re-checks each move; its refusals become clean 403/409 answers.
// Registered by TimesheetsModule in the API only.
import {
  approvalActions,
  approvalSteps,
  employeeCostRates,
  scoped,
  timesheetEntries,
} from '@bos/db';
import { Logger } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import type { ApprovalSubject } from '../approvals/requests.service';
import { TIMESHEET_ENTRY_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import {
  conflict,
  noRateInForce,
  rethrowTimesheetDbError,
  type TimesheetEntryRow,
} from './timesheets.rules';

type Outcome = 'approved' | 'returned' | 'rejected';

const notWaiting = () => conflict('The timesheet entry is not waiting for this decision');

/** round(hours * rate, 2), exactly. */
const amountOf = (hours: string, rate: string): string =>
  new Decimal(hours).times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export class TimesheetEntrySubject implements ApprovalSubject {
  readonly documentType = TIMESHEET_ENTRY_DOCUMENT_TYPE;
  private readonly log = new Logger(TimesheetEntrySubject.name);

  /** Stage 1 (the line manager) approved: the only non-final step of the timesheet workflow. */
  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const entry = await this.lockEntry(tx, scope, documentId);
    if (entry?.status !== 'submitted') {
      this.log.error(
        `timesheet entry ${documentId} is ${entry?.status ?? 'missing'}; refusing step ${step.stepKey}`,
      );
      throw notWaiting();
    }
    await this.write(tx, scope, entry, {
      status: 'line_manager_approved',
      lineManagerApprovedBy: step.deciderUserId,
      lineManagerApprovedAt: step.decidedAt,
      updatedAt: step.decidedAt,
    });
  }

  async onDecided(tx: DbTransaction, documentId: string, outcome: Outcome): Promise<void> {
    const { scope } = await readTxContext(tx);
    const entry = await this.lockEntry(tx, scope, documentId);
    if (entry === undefined || entry.approvalRequestId === null) throw notWaiting();
    if (outcome === 'approved') return this.approve(tx, scope, entry, entry.approvalRequestId);

    if (entry.status !== 'submitted' && entry.status !== 'line_manager_approved') {
      throw notWaiting();
    }
    const [action] = await tx
      .select({ comment: approvalActions.comment, createdAt: approvalActions.createdAt })
      .from(approvalActions)
      .where(
        and(
          eq(approvalActions.tenantId, scope.tenantId),
          eq(approvalActions.requestId, entry.approvalRequestId),
          eq(approvalActions.action, outcome === 'returned' ? 'return' : 'reject'),
        ),
      )
      .orderBy(desc(approvalActions.createdAt))
      .limit(1);
    const reason = action?.comment?.trim() ?? '';
    // The engine requires a comment to return or reject; an empty one would fail the reason CHECK as a 500.
    if (reason === '') throw conflict('A return or rejection of a timesheet entry needs a reason');
    await this.write(tx, scope, entry, {
      status: outcome,
      decisionReason: reason,
      updatedAt: action!.createdAt,
    });
  }

  /** The final approval: the decider and time of the last approved step, and the rate in force frozen. */
  private async approve(
    tx: DbTransaction,
    scope: TxScope,
    entry: TimesheetEntryRow,
    requestId: string,
  ): Promise<void> {
    if (entry.status !== 'line_manager_approved') throw notWaiting();
    const [finalStep] = await tx
      .select({ decidedBy: approvalSteps.decidedBy, decidedAt: approvalSteps.decidedAt })
      .from(approvalSteps)
      .where(
        and(
          eq(approvalSteps.tenantId, scope.tenantId),
          eq(approvalSteps.requestId, requestId),
          eq(approvalSteps.status, 'approved'),
        ),
      )
      .orderBy(desc(approvalSteps.seq))
      .limit(1);
    if (finalStep?.decidedBy == null || finalStep.decidedAt == null) throw notWaiting();

    // The rule of timesheet_entries_guard: the latest row from on or before the work date, not ended before it.
    // FOR SHARE, as the guard reads it: a rate change waits for this approval instead of slipping in between.
    const [rate] = await tx
      .select()
      .from(employeeCostRates)
      .where(
        scoped(scope).where(
          employeeCostRates,
          and(
            eq(employeeCostRates.userId, entry.userId),
            lte(employeeCostRates.effectiveFrom, entry.workDate),
            or(
              isNull(employeeCostRates.effectiveTo),
              gte(employeeCostRates.effectiveTo, entry.workDate),
            ),
          ),
        ),
      )
      .orderBy(desc(employeeCostRates.effectiveFrom))
      .limit(1)
      .for('share');
    if (rate === undefined) throw noRateInForce(entry.workDate);

    const billableRate = rate.billableHourlyRate;
    await this.write(tx, scope, entry, {
      status: 'approved',
      approvedBy: finalStep.decidedBy,
      approvedAt: finalStep.decidedAt,
      costRateId: rate.id,
      costCurrency: rate.currency,
      frozenCostRate: rate.hourlyRate,
      computedCost: amountOf(entry.hours, rate.hourlyRate),
      frozenBillableRate: billableRate,
      computedBillableAmount:
        billableRate === null
          ? null
          : entry.billable
            ? amountOf(entry.hours, billableRate)
            : '0.00',
      updatedAt: finalStep.decidedAt,
    });
  }

  private async lockEntry(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<TimesheetEntryRow | undefined> {
    const [entry] = await tx
      .select()
      .from(timesheetEntries)
      .where(scoped(scope).where(timesheetEntries, eq(timesheetEntries.id, id)))
      .for('update');
    return entry;
  }

  /** One guarded UPDATE of the locked entry at its status; the guard's refusals become clean API errors. */
  private async write(
    tx: DbTransaction,
    scope: TxScope,
    entry: TimesheetEntryRow,
    set: Partial<typeof timesheetEntries.$inferInsert>,
  ): Promise<void> {
    let updated: { id: string }[];
    try {
      updated = await tx
        .update(timesheetEntries)
        .set({ ...set, version: sql`${timesheetEntries.version} + 1` })
        .where(
          scoped(scope).where(
            timesheetEntries,
            and(eq(timesheetEntries.id, entry.id), eq(timesheetEntries.status, entry.status)),
          ),
        )
        .returning({ id: timesheetEntries.id });
    } catch (error) {
      rethrowTimesheetDbError(error);
    }
    if (updated.length === 0) throw notWaiting();
  }
}
