'use client';

import Link from 'next/link';

import { Badge } from './badge';
import { Button } from './button';
import styles from './checklist.module.css';
import { Table, Td, Th } from './table';

export interface ChecklistItem {
  key: string;
  label: string;
  state: 'open' | 'done' | 'waived';
  ok: boolean;
  blockers: number;
  detail: string;
  href?: string;
  waivable: boolean;
  signedBy?: string;
  note?: string;
}

const STATUS: Record<
  ChecklistItem['state'],
  { label: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  open: { label: 'Open', tone: 'neutral' },
  done: { label: 'Done', tone: 'success' },
  waived: { label: 'Waived', tone: 'warning' },
};

export function Checklist({
  items,
  onSign,
  onWaive,
  readOnly,
}: {
  items: readonly ChecklistItem[];
  onSign?: (key: string) => void;
  onWaive?: (key: string) => void;
  readOnly?: boolean;
}): React.JSX.Element {
  return (
    <Table caption="Checklist" minWidth={720}>
      <thead>
        <tr>
          <Th>Item</Th>
          <Th>Check</Th>
          <Th>Status</Th>
          <Th>Signed by</Th>
          {!readOnly ? <Th align="end" aria-label="Actions" /> : null}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => {
          const status = STATUS[item.state];
          return (
            <tr key={item.key}>
              <Th scope="row">
                {item.href ? <Link href={item.href}>{item.label}</Link> : item.label}
              </Th>
              <Td>
                <Badge tone={item.ok ? 'success' : 'error'}>
                  {item.ok ? 'Passes' : `${item.blockers} blocker(s)`}
                </Badge>
                <span className={styles.detail}>{item.detail}</span>
              </Td>
              <Td>
                <Badge tone={status.tone}>{status.label}</Badge>
              </Td>
              <Td>
                {item.signedBy ?? '—'}
                {item.note ? <span className={styles.note}>{item.note}</span> : null}
              </Td>
              {!readOnly ? (
                <Td align="end">
                  <div className={styles.actions}>
                    <Button
                      size="small"
                      variant="secondary"
                      onClick={() => onSign?.(item.key)}
                      disabled={!item.ok}
                    >
                      Sign
                    </Button>
                    {item.waivable ? (
                      <Button size="small" variant="ghost" onClick={() => onWaive?.(item.key)}>
                        Waive
                      </Button>
                    ) : null}
                  </div>
                </Td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
