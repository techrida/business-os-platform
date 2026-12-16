import { Injectable } from '@nestjs/common';

import { Dec } from '@bos/money-rules';
import {
  fiscalPeriods,
  glAccountRoles,
  glBooks,
  journalLines,
  payslips,
  payrollRuns,
  payouts,
  scoped,
} from '@bos/db';
import { and, asc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { outstandingByAdvance } from '../../expenses/advances/advances.balances';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import type { TieOutCheck } from '../../gl/engine/tie-out.registry';
import { foldGroupTieOut, type TieOutGroup } from '../../gl/loaders/as-built-tie-outs';

export const T11_LABEL = 'Employees and payroll';

@Injectable()
export class PayrollTieOut {
  constructor(private readonly handoffs: ExpensePayoutPort) {}

  check(): TieOutCheck {
    return {
      key: 'T11',
      label: T11_LABEL,
      run: async (tx, scope, asOf) => await this.run(tx, scope, asOf),
    };
  }

  private async generation(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [book] = await tx
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    return book?.generation ?? 0;
  }

  private async roleAccounts(
    tx: DbTransaction,
    scope: TxScope,
    roleKey: string,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: glAccountRoles.glAccountId })
      .from(glAccountRoles)
      .where(
        and(
          eq(glAccountRoles.tenantId, scope.tenantId),
          eq(glAccountRoles.organizationId, scope.organizationId),
          eq(glAccountRoles.roleKey, roleKey),
        ),
      );
    return [...new Set(rows.map((row) => row.id))];
  }

  private async lines(
    tx: DbTransaction,
    scope: TxScope,
    accountIds: string[],
    generation: number,
    asOf: string,
  ) {
    if (accountIds.length === 0) return [];
    return tx
      .select({ debitNpr: journalLines.debitNpr, creditNpr: journalLines.creditNpr })
      .from(journalLines)
      .where(
        and(
          eq(journalLines.tenantId, scope.tenantId),
          eq(journalLines.organizationId, scope.organizationId),
          eq(journalLines.generation, generation),
          inArray(journalLines.glAccountId, accountIds),
          lte(journalLines.accountingDate, asOf),
        ),
      );
  }

  private async run(tx: DbTransaction, scope: TxScope, asOf: string) {
    const generation = await this.generation(tx, scope);
    const [employeePayableAccounts, employeeAdvancesAccounts, salaryPayableAccounts] =
      await Promise.all([
        this.roleAccounts(tx, scope, 'employee_payable'),
        this.roleAccounts(tx, scope, 'employee_advances'),
        this.roleAccounts(tx, scope, 'salary_payable'),
      ]);
    const [payableLines, advanceLines, salaryLines] = await Promise.all([
      this.lines(tx, scope, employeePayableAccounts, generation, asOf),
      this.lines(tx, scope, employeeAdvancesAccounts, generation, asOf),
      this.lines(tx, scope, salaryPayableAccounts, generation, asOf),
    ]);
    const employeePayableLedger = payableLines.reduce(
      (sum, line) => sum.plus(line.creditNpr).minus(line.debitNpr),
      new Dec(0),
    );
    const employeeAdvancesLedger = advanceLines.reduce(
      (sum, line) => sum.plus(line.debitNpr).minus(line.creditNpr),
      new Dec(0),
    );
    const salaryPayableLedger = salaryLines.reduce(
      (sum, line) => sum.plus(line.creditNpr).minus(line.debitNpr),
      new Dec(0),
    );

    const openHandoffs = await this.handoffs.listOpenHandoffs(tx, scope, {
      status: ['open', 'picked'],
      kind: ['expense_reimbursement'],
    });
    const employeePayableRecords = openHandoffs.reduce(
      (sum, handoff) => sum.plus(handoff.amountNpr),
      new Dec(0),
    );
    const balances = await outstandingByAdvance(tx, scope, { asOf });
    const employeeAdvancesRecords = [...balances.values()].reduce(
      (sum, value) => (new Dec(value).gt(0) ? sum.plus(value) : sum),
      new Dec(0),
    );
    const salaryRows = await tx
      .select({ net: payslips.net })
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
      .leftJoin(
        payouts,
        and(
          eq(payouts.tenantId, payslips.tenantId),
          eq(payouts.organizationId, payslips.organizationId),
          eq(payouts.id, payslips.paidPayoutId),
        ),
      )
      .where(
        scoped(scope).where(
          payslips,
          and(
            inArray(payslips.status, ['final', 'published', 'unpublished']),
            eq(payrollRuns.status, 'locked'),
            lte(fiscalPeriods.endDate, asOf),
            or(isNull(payslips.paidPayoutId), gt(payouts.paidOn, asOf)),
          ),
        ),
      );
    const salaryPayableRecords = salaryRows.reduce((sum, row) => sum.plus(row.net), new Dec(0));

    const groups: TieOutGroup[] = [
      {
        key: 'employee_advances',
        ledger: employeeAdvancesLedger,
        records: employeeAdvancesRecords,
      },
      { key: 'employee_payable', ledger: employeePayableLedger, records: employeePayableRecords },
      { key: 'salary_payable', ledger: salaryPayableLedger, records: salaryPayableRecords },
    ];
    const folded = foldGroupTieOut(groups);

    const superseded = await tx
      .select({
        id: payrollRuns.id,
        fiscalPeriodId: payrollRuns.fiscalPeriodId,
        kind: payrollRuns.kind,
      })
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.status, 'superseded')))
      .orderBy(asc(payrollRuns.id));
    let explainedBy: string | null = null;
    for (const run of superseded) {
      const [locked] = await tx
        .select({ id: payrollRuns.id })
        .from(payrollRuns)
        .where(
          scoped(scope).where(
            payrollRuns,
            and(
              eq(payrollRuns.fiscalPeriodId, run.fiscalPeriodId),
              eq(payrollRuns.kind, run.kind),
              eq(payrollRuns.status, 'locked'),
            ),
          ),
        )
        .limit(1);
      if (locked === undefined) {
        explainedBy = `Payroll run ${run.id} was superseded and its new version is not locked yet`;
        break;
      }
    }
    return { ...folded, explainedBy };
  }
}
