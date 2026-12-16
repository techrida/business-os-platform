import type { PostingEventV2 } from '@bos/contracts';
import type { PayoutRow } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ConflictException } from '@nestjs/common';

import type { PayoutHandoff } from '../../expenses/handoffs/expense-payout.port';
import { PayoutError } from '../payout.errors';

export type EmployeeComponentKey = 'reimbursement' | 'advance' | 'refund';

export interface HandoffForPayout {
  id: string;
  kind: PayoutHandoff['kind'];
  employeeId: string;
  direction: PayoutHandoff['direction'];
  amountNpr: string;
  status: PayoutHandoff['status'];
  sourceNumber: string;
}

export function checkHandoffs(handoffs: readonly HandoffForPayout[]): {
  employeeId: string;
  direction: 'pay' | 'collect';
  amount: string;
} {
  for (const handoff of handoffs) {
    if (handoff.status !== 'open' || handoff.kind === 'advance_payroll_recovery') {
      throw new ConflictException({
        code: 'HANDOFF_NOT_OPEN',
        message: 'This item is no longer waiting for payment',
        details: { handoffId: handoff.id },
      });
    }
  }

  const employeeIds = new Set(handoffs.map((handoff) => handoff.employeeId));
  const directions = new Set(handoffs.map((handoff) => handoff.direction));
  if (employeeIds.size > 1 || directions.size > 1) {
    throw new PayoutError(
      'PAYOUT_LINES_INVALID',
      'All items of one payment belong to one employee and go one way',
    );
  }

  const first = handoffs[0]!;
  const amount = handoffs.reduce((sum, handoff) => sum.plus(handoff.amountNpr), new Dec(0));
  return {
    employeeId: first.employeeId,
    direction: first.direction === 'pay_employee' ? 'pay' : 'collect',
    amount: amount.toFixed(2),
  };
}

export function componentKeyOf(kind: PayoutHandoff['kind']): EmployeeComponentKey {
  switch (kind) {
    case 'expense_reimbursement':
      return 'reimbursement';
    case 'advance_disbursement':
      return 'advance';
    case 'advance_refund_due':
      return 'refund';
    case 'advance_payroll_recovery':
      throw new Error('advance_payroll_recovery is closed by payroll');
    default:
      throw new Error('Unsupported employee payout handoff kind');
  }
}

export function needsEmployeeBankAccount(direction: 'pay' | 'collect', method: string): boolean {
  return direction === 'pay' && ['bank_transfer', 'wire', 'qr'].includes(method);
}

export function employeePostingEvent(
  payout: PayoutRow,
  lines: readonly { amount: string; kind: PayoutHandoff['kind']; sourceNumber: string }[],
): PostingEventV2 {
  const isPay = payout.direction === 'pay';
  const components = lines.map((line) => {
    const key = componentKeyOf(line.kind);
    if ((isPay && key === 'refund') || (!isPay && key !== 'refund')) {
      throw new Error('direction and handoff kind disagree');
    }
    return {
      key,
      amount: line.amount,
      amountNpr: line.amount,
      link: { ownerType: 'company_bank_account', ownerId: payout.fromBankAccountId! },
      dims: { employeeId: payout.employeeId! },
      memo: line.sourceNumber,
    };
  });

  return {
    eventType: isPay ? 'finance.employee_payout.confirmed' : 'finance.employee_refund.confirmed',
    sourceType: 'employee_payout',
    sourceId: payout.id,
    accountingDate: payout.paidOn,
    documentDate: payout.paidOn,
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    party: { kind: 'employee', id: payout.employeeId! },
    components,
  };
}

export function employeeReversalEvent(payout: PayoutRow, today: string): PostingEventV2 {
  const isPay = payout.direction === 'pay';
  return {
    eventType: isPay ? 'finance.employee_payout.reversed' : 'finance.employee_refund.reversed',
    sourceType: 'employee_payout',
    sourceId: payout.id,
    accountingDate: today,
    documentDate: payout.paidOn,
    documentNumber: payout.number ?? undefined,
    currency: 'NPR',
    fxRate: '1',
    fxSource: null,
    fxDate: null,
    party: { kind: 'employee', id: payout.employeeId! },
    components: [],
    reverses: {
      sourceType: 'employee_payout',
      sourceId: payout.id,
      eventType: isPay ? 'finance.employee_payout.confirmed' : 'finance.employee_refund.confirmed',
    },
  };
}
