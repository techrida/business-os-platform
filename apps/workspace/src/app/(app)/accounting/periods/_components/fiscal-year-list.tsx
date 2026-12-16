import { randomUUID } from 'node:crypto';

import type { FiscalPeriodStatus, FiscalYearDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { RecordApproval } from '@/lib/record-approval.server';

import styles from '../periods.module.css';
import { PeriodActions } from './period-actions';

export interface FiscalYearListProps {
  years: readonly FiscalYearDto[];
  canClose: boolean;
  selectedPeriodId: string | null;
  approval: RecordApproval | null;
}

const STATUS_LABEL: Record<
  FiscalPeriodStatus,
  { label: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  open: { label: 'Open', tone: 'success' },
  soft_closed: { label: 'Soft closed', tone: 'warning' },
  hard_closed: { label: 'Hard closed', tone: 'neutral' },
};

export function FiscalYearList({
  years,
  canClose,
  selectedPeriodId,
  approval,
}: FiscalYearListProps) {
  return (
    <div className={styles.stack}>
      {years.map((year) => {
        const holdsSelected =
          selectedPeriodId !== null &&
          year.periods.some((period) => period.id === selectedPeriodId);

        return (
          <Panel
            key={year.id}
            title={`Fiscal year ${year.label}`}
            description={`${year.startDate} to ${year.endDate}`}
          >
            <Table caption={`Periods of fiscal year ${year.label}`} minWidth={600}>
              <thead>
                <tr>
                  <Th>Period</Th>
                  <Th>Dates (AD)</Th>
                  <Th>Status</Th>
                  <Th align="end">Not posted</Th>
                  {canClose ? <Th aria-label="Actions" /> : null}
                </tr>
              </thead>
              <tbody>
                {year.periods.map((period) => {
                  const status = STATUS_LABEL[period.status];
                  return (
                    <tr key={period.id}>
                      <Td>
                        <div className={styles.nameCell}>
                          <span>{period.name}</span>
                          {period.status !== 'open' ? (
                            <Link
                              href={`/accounting/periods/${period.id}/close`}
                              className={styles.link}
                            >
                              Close checklist
                            </Link>
                          ) : null}
                          {period.reopenRequestId !== null && period.status === 'hard_closed' ? (
                            <Link
                              href={`/accounting/periods?period=${period.id}`}
                              className={styles.link}
                            >
                              Reopen request
                            </Link>
                          ) : null}
                        </div>
                      </Td>
                      <Td nowrap>{`${period.startDate} to ${period.endDate}`}</Td>
                      <Td>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </Td>
                      <Td align="end" nowrap>
                        {period.notPosted === null ? '—' : String(period.notPosted)}
                      </Td>
                      {canClose ? (
                        <Td>
                          <PeriodActions period={period} />
                        </Td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </Table>

            {holdsSelected && approval !== null ? (
              <div className={styles.approval}>
                <RecordApprovalPanel
                  approval={approval.approval}
                  canDecide={approval.canDecide}
                  idempotencyKey={randomUUID()}
                  reloadHref={`/accounting/periods?period=${selectedPeriodId}`}
                  title="Reopen request"
                />
              </div>
            ) : null}
          </Panel>
        );
      })}
    </div>
  );
}
