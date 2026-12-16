import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  fiscalPeriods,
  payrollRuns,
  payslips,
  scoped,
  type PayoutLineRow,
  type PayoutRow,
} from '@bos/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../invoices/invoice-support';
import { LedgerService } from '../../ledger/ledger.service';
import type { EmployeeSalaryBranch } from '../../payouts/employee/employee-payee.handler';
import { PayrollError } from '../config/payroll-components.service';
import {
  assertSalaryLines,
  PAYROLL_OUTPUTS_CLOCK,
  salaryLineLabel,
  salaryPostingEvent,
  salaryReversalEvent,
} from './salary-payout.rules';

@Injectable()
export class SalaryPayoutBranch implements EmployeeSalaryBranch {
  constructor(
    private readonly ledger: LedgerService,
    @Optional()
    @Inject(PAYROLL_OUTPUTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    assertSalaryLines(payout, lines);
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
      const [updated] = await tx
        .update(payslips)
        .set({ paidPayoutId: payout.id, updatedAt: this.clock() })
        .where(
          scoped(scope).where(
            payslips,
            and(eq(payslips.id, line.payslipId!), isNull(payslips.paidPayoutId)),
          ),
        )
        .returning({ id: payslips.id });
      if (updated === undefined) {
        throw new PayrollError('payroll_run_paid', 'A payslip of this run is already paid');
      }
    }
    await this.ledger.recordPosting(tx, scope, actor, salaryPostingEvent(payout, lines));
  }

  async onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    _reason: string,
  ): Promise<void> {
    assertSalaryLines(payout, lines);
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
      await tx
        .update(payslips)
        .set({ paidPayoutId: null, updatedAt: this.clock() })
        .where(
          scoped(scope).where(
            payslips,
            and(eq(payslips.id, line.payslipId!), eq(payslips.paidPayoutId, payout.id)),
          ),
        );
    }
    await this.ledger.recordPosting(
      tx,
      scope,
      actor,
      salaryReversalEvent(payout, kathmanduDay(this.clock())),
    );
  }

  async lineLabels(
    tx: DbTransaction,
    scope: TxScope,
    lines: readonly PayoutLineRow[],
  ): Promise<Map<string, string>> {
    const payslipIds = [
      ...new Set(lines.map((line) => line.payslipId).filter((id): id is string => id !== null)),
    ];
    if (payslipIds.length === 0) return new Map();
    const rows = await tx
      .select({ payslipId: payslips.id, periodName: fiscalPeriods.name })
      .from(payslips)
      .innerJoin(
        payrollRuns,
        and(
          eq(payrollRuns.tenantId, payslips.tenantId),
          eq(payrollRuns.organizationId, payslips.organizationId),
          eq(payrollRuns.id, payslips.runId),
        ),
      )
      .innerJoin(
        fiscalPeriods,
        and(
          eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
          eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
          eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
        ),
      )
      .where(scoped(scope).where(payslips, inArray(payslips.id, payslipIds)));
    const labelByPayslip = new Map(
      rows.map((row) => [row.payslipId, salaryLineLabel(row.periodName)]),
    );
    const labels = new Map<string, string>();
    for (const line of lines) {
      if (line.payslipId === null) continue;
      const label = labelByPayslip.get(line.payslipId);
      if (label !== undefined) labels.set(line.id, label);
    }
    return labels;
  }
}
