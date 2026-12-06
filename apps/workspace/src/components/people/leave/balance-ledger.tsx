// The balance ledger of one employee (P7 unit H11): every append-only entry with a running balance per type.
// The running sum is kept in whole hundredths of a day: the workspace has no @bos/people-rules dependency.
import type { LeaveBalanceEntryDto } from '@bos/contracts';

import { Table, Td, Th } from '@/components/ui/table';

import { LEAVE_ENTRY_KIND_LABELS, LEAVE_SOURCE_LABELS } from '../labels/leave';
import styles from './leave.module.css';

export interface BalanceLedgerProps {
  entries: readonly LeaveBalanceEntryDto[];
  typeNames: Readonly<Record<string, string>>;
}

const hundredths = (days: string): number => Math.round(Number(days) * 100);
const plain = (h: number): string => (h / 100).toFixed(2);
const signed = (h: number): string => (h >= 0 ? `+${plain(h)}` : plain(h));

export function BalanceLedger({ entries, typeNames }: BalanceLedgerProps): React.JSX.Element {
  if (entries.length === 0) return <p className={styles.muted}>No entries yet</p>;
  const running = new Map<string, number>();
  return (
    <Table caption="Balance ledger">
      <thead>
        <tr>
          <Th>Date</Th>
          <Th>Entry</Th>
          <Th align="end">Days</Th>
          <Th align="end">Balance</Th>
          <Th>Source</Th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => {
          const days = hundredths(e.days);
          const balance = (running.get(e.leaveTypeId) ?? 0) + days;
          running.set(e.leaveTypeId, balance);
          const typeName = typeNames[e.leaveTypeId];
          return (
            <tr key={e.id}>
              <Td nowrap>{e.effectiveDate}</Td>
              <Td>
                {LEAVE_ENTRY_KIND_LABELS[e.entryKind]}
                {typeName ? ` · ${typeName}` : null}
                {e.note ? (
                  <>
                    <br />
                    <span className={styles.muted}>{e.note}</span>
                  </>
                ) : null}
              </Td>
              <Td align="end">{signed(days)}</Td>
              <Td align="end">{plain(balance)}</Td>
              <Td>{LEAVE_SOURCE_LABELS[e.sourceType]}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
