import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { BankEntryDto } from '@bos/contracts';
import { money } from '@/lib/kernel-format';

import { BANK_ENTRY_KIND_LABELS } from '../_lib/model';
import { EntryActions } from './entry-actions';

export function PendingEntries(props: {
  waiting: readonly BankEntryDto[];
  recent: readonly BankEntryDto[];
  canConfirm: boolean;
  waitingError?: string;
  recentError?: string;
}): ReactNode {
  return (
    <div>
      <Panel title="Waiting for confirmation">
        {props.waitingError ? (
          <Alert tone="error" role="alert">
            {props.waitingError}
          </Alert>
        ) : props.waiting.length === 0 ? (
          <EmptyState title="Nothing is waiting for confirmation." headingLevel={3} />
        ) : (
          <Table caption="Bank entries waiting for confirmation" minWidth={640}>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Kind</Th>
                <Th>From</Th>
                <Th>To</Th>
                <Th align="end">Amount</Th>
                <Th>Recorded by</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {props.waiting.map((entry) => (
                <tr key={entry.id}>
                  <Td nowrap>{entry.entryDate}</Td>
                  <Td>{BANK_ENTRY_KIND_LABELS[entry.kind]}</Td>
                  <Td>{entry.fromAccountName ?? '-'}</Td>
                  <Td>{entry.toAccountName ?? '-'}</Td>
                  <Td align="end" nowrap>
                    {money(entry.amount, entry.currency)}
                  </Td>
                  <Td>{entry.recordedByName}</Td>
                  <Td align="end">
                    {props.canConfirm ? (
                      <EntryActions entry={entry} idempotencyKey={randomUUID()} />
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      <Panel title="Recent entries">
        {props.recentError ? (
          <Alert tone="error" role="alert">
            {props.recentError}
          </Alert>
        ) : props.recent.length === 0 ? (
          <EmptyState title="No confirmed entries yet." headingLevel={3} />
        ) : (
          <Table caption="Recent bank entries" minWidth={640}>
            <thead>
              <tr>
                <Th>Number</Th>
                <Th>Date</Th>
                <Th>Kind</Th>
                <Th>From</Th>
                <Th>To</Th>
                <Th align="end">Amount</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {props.recent.map((entry) => (
                <tr key={entry.id}>
                  <Td>{entry.number ?? '-'}</Td>
                  <Td nowrap>{entry.entryDate}</Td>
                  <Td>{BANK_ENTRY_KIND_LABELS[entry.kind]}</Td>
                  <Td>{entry.fromAccountName ?? '-'}</Td>
                  <Td>{entry.toAccountName ?? '-'}</Td>
                  <Td align="end" nowrap>
                    {money(entry.amount, entry.currency)}
                  </Td>
                  <Td align="end">
                    {props.canConfirm ? (
                      <EntryActions entry={entry} idempotencyKey={randomUUID()} />
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
