import { Injectable } from '@nestjs/common';

import { fiscalPeriods, payslips, payouts, scoped } from '@bos/db';
import { and, count, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollError } from '../config/payroll-components.service';
import type { PayrollRunLifecycleHook, PayrollRunRow } from '../runs/payroll-runs.service';

@Injectable()
export class PayrollRecoveryHook implements PayrollRunLifecycleHook {
  readonly key = 'finance.payroll_outputs';

  constructor(
    private readonly inputs: PayrollInputsPort,
    private readonly handoffs: ExpensePayoutPort,
  ) {}

  async onLocked(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void> {
    const [period] = await tx
      .select({
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
        endDate: fiscalPeriods.endDate,
      })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, run.fiscalPeriodId)));
    if (period === undefined) throw new Error(`payroll run ${run.id}: period not found`);
    const register = await this.inputs.getLockedRegister(
      tx,
      scope,
      period.startDate,
      period.endDate,
    );
    if (register === null || register.id !== run.inputRegisterId) {
      throw new Error(`payroll run ${run.id}: locked register does not match`);
    }
    const slipRows = await tx
      .select({ employeeId: payslips.employeeId })
      .from(payslips)
      .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
    const paid = new Set(slipRows.map((row) => row.employeeId));
    const lines = register.lines
      .filter(
        (line) =>
          line.kind === 'advance_recovery' && paid.has(line.employeeId) && line.amountNpr !== null,
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const line of lines) {
      if (line.sourceId === null) throw new Error(`recovery line ${line.id} has no handoff`);
      // H16's recordPayrollRecovery settles a cleared advance and cancels its open collection handoffs, so
      // close the handoff before marking the recovery; the recovery write is still once per register line.
      const handoff = await this.handoffs.getHandoff(tx, scope, line.sourceId);
      if (handoff.status !== 'done') {
        await this.handoffs.markDone(tx, scope, handoff.id, {
          reference: `Payroll ${period.name}`,
          doneAt: run.lockedAt ?? new Date(),
        });
      }
      await this.inputs.markRecovered(tx, scope, line.id, line.amountNpr!);
    }
  }

  async beforeSupersede(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void> {
    const [row] = await tx
      .select({ n: count() })
      .from(payouts)
      .where(
        scoped(scope).where(
          payouts,
          and(
            eq(payouts.payrollRunId, run.id),
            inArray(payouts.status, ['recorded', 'confirmed']),
          ),
        ),
      );
    if (Number(row?.n ?? 0) > 0) {
      throw new PayrollError('payroll_run_paid', 'A payslip of this run is already paid');
    }
  }
}
