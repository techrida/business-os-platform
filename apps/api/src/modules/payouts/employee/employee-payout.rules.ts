import type { PostingEventV2 } from '@bos/contracts';
import type { PayoutRow } from '@bos/db';

import type { PayoutHandoff } from '../../expenses/handoffs/expense-payout.port';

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

export function checkHandoffs(_handoffs: readonly HandoffForPayout[]): {
  employeeId: string;
  direction: 'pay' | 'collect';
  amount: string;
} {
  throw new Error('not implemented');
}

export function componentKeyOf(_kind: PayoutHandoff['kind']): EmployeeComponentKey {
  throw new Error('not implemented');
}

export function needsEmployeeBankAccount(_direction: 'pay' | 'collect', _method: string): boolean {
  throw new Error('not implemented');
}

export function employeePostingEvent(
  _payout: PayoutRow,
  _lines: readonly { amount: string; kind: PayoutHandoff['kind']; sourceNumber: string }[],
): PostingEventV2 {
  throw new Error('not implemented');
}

export function employeeReversalEvent(_payout: PayoutRow, _today: string): PostingEventV2 {
  throw new Error('not implemented');
}
