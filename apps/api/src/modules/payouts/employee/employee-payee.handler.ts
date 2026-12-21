import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';

import type { Actor, TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';
import { EmployeesService } from '../../employees/employees.service';
import { ExpensePayoutPort, type PayoutHandoff } from '../../expenses/handoffs/expense-payout.port';
import { LedgerService } from '../../ledger/ledger.service';
import type { PayoutLineRow, PayoutRow } from '@bos/db';
import { employeePostingEvent, employeeReversalEvent } from './employee-payout.rules';
import { EMPLOYEE_PAYOUT_OWNER_TYPE } from './employee-payout-owner.policy';
import { kathmanduDay, type PayoutProofOwner } from '../payout.rules';
import type { PayoutPayeeDescriber, PayoutPayeeHandler } from '../payouts.service';

export const EMPLOYEE_PAYOUTS_CLOCK = Symbol('EMPLOYEE_PAYOUTS_CLOCK');

export interface EmployeeSalaryBranch {
  onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void>;
  onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    reason: string,
  ): Promise<void>;
  lineLabels(
    tx: DbTransaction,
    scope: TxScope,
    lines: readonly PayoutLineRow[],
  ): Promise<Map<string, string>>;
}

@Injectable()
export class EmployeePayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'employee' as const;
  readonly describer: PayoutPayeeDescriber;
  private salary: EmployeeSalaryBranch | undefined;

  constructor(
    private readonly ledger: LedgerService,
    private readonly handoffs: ExpensePayoutPort,
    private readonly employees: EmployeesService,
    @Optional()
    @Inject(EMPLOYEE_PAYOUTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.describer = {
      payeeNames: async (tx, scope, payouts) => {
        const names = new Map<string, string>();
        for (const payout of payouts) {
          try {
            const employee = await this.employees.getEmployeeRef(tx, scope, payout.employeeId!);
            names.set(payout.id, employee.displayName);
          } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
          }
        }
        return names;
      },
      lineLabels: async (tx, scope, lines) => {
        const labels = new Map<string, string>();
        const payslipLines = lines.filter((line) => line.sourceKind === 'payslip');
        if (payslipLines.length > 0 && this.salary !== undefined) {
          const salaryLabels = await this.salary.lineLabels(tx, scope, payslipLines);
          for (const [lineId, label] of salaryLabels) labels.set(lineId, label);
        }
        for (const line of lines) {
          if (line.sourceKind !== 'people_handoff' || line.handoffId === null) continue;
          try {
            const handoff = await this.handoffs.getHandoff(tx, scope, line.handoffId);
            labels.set(line.id, handoff.sourceNumber);
          } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
          }
        }
        return labels;
      },
    };
  }

  setSalaryBranch(branch: EmployeeSalaryBranch): void {
    if (this.salary !== undefined) throw new Error('salary branch registered twice');
    this.salary = branch;
  }

  async onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    const kinds = [...new Set(lines.map((line) => line.sourceKind))];
    if (kinds.length === 1 && kinds[0] === 'payslip') {
      if (this.salary === undefined) throw new Error('salary payouts need PayrollOutputsModule');
      await this.salary.onConfirmed(tx, scope, actor, payout, lines);
      return;
    }
    if (kinds.length > 1) throw new Error(`payout ${payout.id} mixes salary and other lines`);
    const collected: { amount: string; kind: PayoutHandoff['kind']; sourceNumber: string }[] = [];
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
      if (line.sourceKind !== 'people_handoff' || line.handoffId === null) {
        throw new Error(`employee payout line ${line.lineNo} is ${line.sourceKind}`);
      }
      const handoff = await this.handoffs.markDone(tx, scope, line.handoffId, {
        reference: payout.bankReference ?? `Paid on ${payout.paidOn}`,
        doneAt: this.clock(),
      });
      collected.push({
        amount: line.amount,
        kind: handoff.kind,
        sourceNumber: handoff.sourceNumber,
      });
    }
    await this.ledger.recordPosting(tx, scope, actor, employeePostingEvent(payout, collected));
  }

  async onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    reason: string,
  ): Promise<void> {
    const kinds = [...new Set(lines.map((line) => line.sourceKind))];
    if (kinds.length === 1 && kinds[0] === 'payslip') {
      if (this.salary === undefined) throw new Error('salary payouts need PayrollOutputsModule');
      await this.salary.onReversed(tx, scope, actor, payout, lines, reason);
      return;
    }
    if (kinds.length > 1) throw new Error(`payout ${payout.id} mixes salary and other lines`);
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
      if (line.sourceKind === 'people_handoff' && line.handoffId !== null) {
        await this.handoffs.reopen(tx, scope, line.handoffId, reason);
      }
    }
    await this.ledger.recordPosting(
      tx,
      scope,
      actor,
      employeeReversalEvent(payout, kathmanduDay(this.clock())),
    );
  }

  async onReleased(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
      if (line.sourceKind === 'people_handoff' && line.handoffId !== null) {
        await this.handoffs.release(tx, scope, line.handoffId);
      }
    }
  }

  proofOwner(payout: PayoutRow): PayoutProofOwner {
    if (payout.payrollRunId !== null) {
      return {
        ownerType: 'salary_payout',
        ownerId: payout.payrollRunId,
        sharedAcrossPayouts: true,
      };
    }
    return {
      ownerType: EMPLOYEE_PAYOUT_OWNER_TYPE,
      ownerId: payout.employeeId!,
    };
  }
}
