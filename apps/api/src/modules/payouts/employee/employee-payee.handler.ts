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

@Injectable()
export class EmployeePayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'employee' as const;
  readonly describer: PayoutPayeeDescriber;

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

  async onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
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
    return {
      ownerType: EMPLOYEE_PAYOUT_OWNER_TYPE,
      ownerId: payout.employeeId!,
    };
  }
}
