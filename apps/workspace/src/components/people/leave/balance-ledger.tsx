// The balance ledger of one employee (P7 unit H11): every append-only entry with a running balance per type.
import type { LeaveBalanceEntryDto } from '@bos/contracts';

export interface BalanceLedgerProps {
  entries: readonly LeaveBalanceEntryDto[];
  typeNames: Readonly<Record<string, string>>;
}

export function BalanceLedger(_props: BalanceLedgerProps): React.JSX.Element {
  throw new Error('not implemented');
}
