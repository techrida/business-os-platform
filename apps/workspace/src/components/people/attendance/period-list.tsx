'use client';

import type { AttendancePeriodDto, PeriodReopenScopeValue } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { lockPeriodAction } from '@/app/(app)/attendance/periods/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { when } from '@/lib/kernel-format';

import { ATTENDANCE_PERIOD_STATUS_LABELS } from '../labels/attendance-periods';
import { ReopenDialog } from './reopen-dialog';

export interface PeriodListProps {
  periods: readonly AttendancePeriodDto[];
  today: string;
  canLock: boolean;
  reopenScopes: readonly PeriodReopenScopeValue[];
}

export function PeriodList({
  periods,
  today,
  canLock,
  reopenScopes,
}: PeriodListProps): React.JSX.Element {
  const router = useRouter();
  const [reopenId, setReopenId] = useState<string | null>(null);

  if (periods.length === 0) return <EmptyState title="No periods yet" />;

  return (
    <Table caption="Attendance periods" minWidth={640}>
      <thead>
        <tr>
          <Th>Period</Th>
          <Th>Status</Th>
          <Th>Locked by</Th>
          <Th>Locked on</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {periods.map((period) => {
          const canLockRow = canLock && period.status === 'open' && period.periodEnd < today;
          const canAskReopen =
            period.status === 'locked' &&
            period.reopenRequestId === null &&
            reopenScopes.length > 0;
          return (
            <tr key={period.id}>
              <Td>{period.label}</Td>
              <Td>
                <Badge tone={period.status === 'locked' ? 'success' : 'neutral'}>
                  {ATTENDANCE_PERIOD_STATUS_LABELS[period.status]}
                </Badge>{' '}
                {period.reopenRequestId !== null ? (
                  <Badge tone="warning">Reopening asked</Badge>
                ) : null}
              </Td>
              <Td>{period.lockedByName ?? '—'}</Td>
              <Td>{period.lockedAt ? when(period.lockedAt, 'date') : '—'}</Td>
              <Td align="end">
                {canLockRow ? (
                  <div>
                    <ConfirmDialog
                      trigger={<Button variant="secondary">Lock</Button>}
                      title={`Lock ${period.label}?`}
                      description="Attendance for these days can no longer change. Corrections for them will need Management approval."
                      confirmLabel="Lock"
                      onConfirm={async () => {
                        const result = await lockPeriodAction({
                          id: period.id,
                          expectedVersion: period.version,
                        });
                        if (result.ok) {
                          toast.success(result.message);
                          router.refresh();
                          return undefined;
                        }
                        toast.error(result.message);
                        return false;
                      }}
                    />
                    {period.queuedDays > 0 ? <p>Days still being recalculated</p> : null}
                  </div>
                ) : null}
                {canAskReopen ? (
                  <>
                    <Button variant="secondary" onClick={() => setReopenId(period.id)}>
                      Ask to reopen
                    </Button>
                    {reopenId === period.id ? (
                      <ReopenDialog
                        period={period}
                        scopes={reopenScopes}
                        onDone={() => {
                          setReopenId(null);
                          router.refresh();
                        }}
                      />
                    ) : null}
                  </>
                ) : null}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
