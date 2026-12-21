'use client';

import type { FiscalYearDto } from '@bos/contracts';
import Link from 'next/link';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Panel } from '@/components/ui/panel';
import { initialPeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';

import { closeFiscalYearAction } from '../actions';

export function YearCloseCard({ year, canClose }: { year: FiscalYearDto; canClose: boolean }) {
  const lastMonth = year.periods[year.periods.length - 1];
  const blocked = year.periods.some((period) => period.status !== 'hard_closed');
  return (
    <Panel title="Year end">
      {year.status === 'closed' ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <p>{`Fiscal year ${year.label} is closed.`}</p>
          {year.closingJournalId ? (
            <Link href={`/accounting/journals/${year.closingJournalId}`}>
              View the closing journal
            </Link>
          ) : null}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          <p>
            When all twelve months are hard closed, close the year to move income and expenses to
            retained earnings.
          </p>
          {canClose ? (
            <div>
              <TransactionFormDialog
                trigger="Close the year"
                title={`Close fiscal year ${year.label}`}
                description="A closing journal moves every income and expense balance of the year to retained earnings. An approved reopen of a month in this year reverses it."
                submit="Close the year"
                successMessage="Year closed"
                initial={initialPeriodFormState(`${year.id}-close-${year.version}`)}
                action={closeFiscalYearAction}
                reloadHref={
                  lastMonth ? `/accounting/periods/${lastMonth.id}/close` : '/accounting/periods'
                }
                blocked={blocked}
              >
                {(state) => (
                  <>
                    <input type="hidden" name="yearId" value={year.id} />
                    <input type="hidden" name="expectedVersion" value={year.version} />
                    <input type="hidden" name="periodId" value={lastMonth?.id ?? ''} />
                    {blocked ? (
                      <p>Hard close every month of the year first.</p>
                    ) : (
                      <p>{`Fiscal year ${year.label} is ready to close.`}</p>
                    )}
                    {state.errors ? (
                      <p role="alert">
                        {state.errors.yearId ??
                          state.errors.expectedVersion ??
                          state.errors.periodId}
                      </p>
                    ) : null}
                  </>
                )}
              </TransactionFormDialog>
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
