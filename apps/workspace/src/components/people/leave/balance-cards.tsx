// One card per leave balance (P7 unit H11): the balance, then what was earned and taken. Server-safe.
import type { LeaveBalanceDto } from '@bos/contracts';

export interface LeaveBalanceCardsProps {
  balances: readonly LeaveBalanceDto[];
}

export function LeaveBalanceCards(_props: LeaveBalanceCardsProps): React.JSX.Element {
  throw new Error('not implemented');
}
