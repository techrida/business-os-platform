// The timesheet_entry approval subject (US-211, D-P5-07, D-P5-11): what each decision on an entry's approval request
// does to the entry. Every hook runs in the deciding transaction (ApprovalsService.act, whichever route decided:
// the inbox or the bulk endpoint), so the approval and the entry commit or roll back together; an entry that is
// not at the stage the decision is about is refused (409) rather than skipped.
// - the `line_manager` step approved: submitted -> line_manager_approved, with the decider and time of the step. Any
//   other non-final step changes nothing on the entry;
// - final approval, which must be the `project_manager` step: line_manager_approved -> approved, with that step's
//   decider and time, and the rate card row in force on the work date frozen onto the entry with its cost and
//   billable figures (exact decimals, rounded half up to 2 places as Postgres round() does for these positive
//   amounts). No rate in force: a clean 409 that tells the approver Finance must add one, and the whole decision
//   rolls back. A final step that is not `project_manager` (a workflow edited out of shape) is refused with a 409
//   that names it, rather than recording the wrong person as the Project Manager;
// - returned / rejected: the status and the approver's comment as decision_reason.
// The DB guard (timesheet_entries_guard, 0227) re-checks each move; its refusals become clean 403/409 answers.
// Registered by TimesheetsModule in the API only.
import { WorkflowSpecSchema } from '@bos/contracts';
import {
  approvalActions,
  approvalRequests,
  approvalSteps,
  employeeCostRates,
  scoped,
  timesheetEntries,
  workflowVersions,
} from '@bos/db';
import { Logger } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import type { ApprovalSubject } from '../approvals/requests.service';
import { placeSteps } from '../approvals/router';
import { TIMESHEET_ENTRY_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import {
  conflict,
  noRateInForce,
  rethrowTimesheetDbError,
  type TimesheetEntryRow,
} from './timesheets.rules';

type Outcome = 'approved' | 'returned' | 'rejected';

/** The spec step ids of TIMESHEET_ENTRY_WORKFLOW_SPEC whose approval the entry records. */
const LINE_MANAGER_STEP = 'line_manager';
const PROJECT_MANAGER_STEP = 'project_manager';

const notWaiting = () => conflict('The timesheet entry is not waiting for this decision');

/**
 * Enough significant digits that hours (numeric(5,2)) times a rate (numeric(18,6)) is exact before the one rounding
 * to cents: the default 20 would round the product first and then again, which can differ from Postgres by a cent.
 */
const ExactDecimal = Decimal.clone({ precision: 64 });

/** round(hours * rate, 2), exactly. */
const amountOf = (hours: string, rate: string): string =>
  new ExactDecimal(hours).times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export class TimesheetEntrySubject implements ApprovalSubject {
  readonly documentType = TIMESHEET_ENTRY_DOCUMENT_TYPE;
  private readonly log = new Logger(TimesheetEntrySubject.name);

  /** A non-final step approved: the entry records the `line_manager` step only. */
  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    if (step.stepKey !== LINE_MANAGER_STEP) return;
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
      .select({
        seq: approvalSteps.seq,
        decidedBy: approvalSteps.decidedBy,
        decidedAt: approvalSteps.decidedAt,
      })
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
    const finalKey = await this.stepKeyOf(tx, scope, requestId, finalStep.seq);
    if (finalKey !== PROJECT_MANAGER_STEP) {
      this.log.error(
        `timesheet entry ${entry.id}: final approval step is ${finalKey ?? 'unknown'}, not ${PROJECT_MANAGER_STEP}`,
      );
      throw conflict(
        `The timesheet workflow's final step is "${finalKey ?? 'unknown'}", not "${PROJECT_MANAGER_STEP}", so this approval cannot be recorded as the Project Manager's. An administrator must fix the timesheet workflow.`,
      );
    }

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

  /**
   * The spec step id of the request's step at `seq`, placed as the engine places it (its frozen spec over its frozen
   * facts), or undefined when there is none.
   */
  private async stepKeyOf(
    tx: DbTransaction,
    scope: TxScope,
    requestId: string,
    seq: number,
  ): Promise<string | undefined> {
    const [row] = await tx
      .select({ spec: workflowVersions.spec, facts: approvalRequests.facts })
      .from(approvalRequests)
      .innerJoin(
        workflowVersions,
        and(
          eq(workflowVersions.tenantId, approvalRequests.tenantId),
          eq(workflowVersions.id, approvalRequests.workflowVersionId),
        ),
      )
      .where(scoped(scope).where(approvalRequests, eq(approvalRequests.id, requestId)));
    if (row === undefined) return undefined;
    const placed = placeSteps(
      WorkflowSpecSchema.parse(row.spec),
      row.facts as Record<string, unknown>,
    );
    return placed[seq - 1]?.spec.id;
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
