import type { LeaveAccrualRunDto, LeaveYearDto } from '@bos/contracts';
import { bsMonthOfDay, bsMonthRange, formatKathmandu, kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { bsMonthLabel } from '@/components/people/labels/leave';
import {
  RunAccrualDialog,
  type AccrualPeriodOption,
} from '@/components/people/leave/run-accrual-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import { listLeaveAccrualRuns, listLeaveYears } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { section } from '../../../settings/section';
import { SectionError } from '../../../settings/ui';

// Leave accrual runs (P7 unit H11): run a whole BS month or a whole open leave year, and see past runs.

export const metadata: Metadata = { title: 'Accrual runs · Business OS' };

/** The last 12 whole BS months up to the month before `today`, newest first. */
function lastMonths(today: string): AccrualPeriodOption[] {
  let { bsYear, bsMonth } = bsMonthOfDay(today);
  const periods: AccrualPeriodOption[] = [];
  for (let i = 0; i < 12; i += 1) {
    bsMonth -= 1;
    if (bsMonth === 0) {
      bsMonth = 12;
      bsYear -= 1;
    }
    const r = bsMonthRange(bsYear, bsMonth);
    periods.push({ value: `${r.start}..${r.end}`, label: bsMonthLabel(r.start) });
  }
  return periods;
}

/** A run over exactly one BS month reads as that month; anything else as its two days. */
function periodLabel(run: LeaveAccrualRunDto): string {
  const { bsYear, bsMonth } = bsMonthOfDay(run.periodStart);
  const month = bsMonthRange(bsYear, bsMonth);
  return month.start === run.periodStart && month.end === run.periodEnd
    ? bsMonthLabel(run.periodStart)
    : `${run.periodStart} to ${run.periodEnd}`;
}

function RunsTable({ runs }: { runs: readonly LeaveAccrualRunDto[] }) {
  return (
    <Table caption="Accrual runs">
      <thead>
        <tr>
          <Th>Period</Th>
          <Th>Status</Th>
          <Th align="end">People</Th>
          <Th>Ran at</Th>
          <Th>Ran by</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id}>
            <Th scope="row">{periodLabel(r)}</Th>
            <Td>{r.status === 'completed' ? 'Completed' : 'Running'}</Td>
            <Td align="end">{r.employeesCount}</Td>
            <Td nowrap>{formatKathmandu(new Date(r.ranAt), 'datetime')}</Td>
            <Td>{r.ranBy === null ? 'Daily job' : 'By HR'}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function AccrualRunsPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/leave/admin/accrual-runs');
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'leave.config.manage')) notFound();

  const [runs, years] = await Promise.all([
    section('view accrual runs', () => listLeaveAccrualRuns(session)),
    section('view leave years', () => listLeaveYears(session)),
  ]);
  const openYears: readonly LeaveYearDto[] = years.ok
    ? years.data.filter((y) => y.status === 'open')
    : [];
  const periods = [
    ...lastMonths(kathmanduDateString(new Date())),
    ...openYears.map((y) => ({
      value: `${y.startDate}..${y.endDate}`,
      label: `Whole leave year ${y.label}`,
    })),
  ];

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Leave', href: '/leave/admin' }, { label: 'Accrual runs' }]} />
      <PageHeader title="Accrual runs" actions={<RunAccrualDialog periods={periods} />} />
      {!runs.ok ? (
        <SectionError message={runs.message} />
      ) : runs.data.length === 0 ? (
        <EmptyState title="No accrual runs yet" />
      ) : (
        <RunsTable runs={runs.data} />
      )}
    </Page>
  );
}
