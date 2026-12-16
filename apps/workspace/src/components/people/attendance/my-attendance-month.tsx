'use client';

import type { AttendanceDayDto } from '@bos/contracts';

import { MonthGrid } from '@/components/ui/month-grid';

import type { AttendanceDayFrom, MonthChoice } from './attendance-views';
import { toMonthGridDays } from './attendance-views';
import styles from './attendance-admin.module.css';

export interface MyAttendanceMonthProps {
  days: readonly AttendanceDayDto[];
  month: MonthChoice;
  from: AttendanceDayFrom;
  basePath: string;
  label: string;
  noNav?: boolean;
}

export function MyAttendanceMonth({
  days,
  month,
  from,
  basePath,
  label,
  noNav = false,
}: MyAttendanceMonthProps): React.JSX.Element {
  return (
    <>
      <MonthGrid
        label={label}
        bsYear={month.bsYear}
        bsMonth={month.bsMonth}
        days={toMonthGridDays(days, from)}
        {...(!noNav
          ? {
              prevHref: `${basePath}?month=${month.prevKey}`,
              ...(month.nextKey ? { nextHref: `${basePath}?month=${month.nextKey}` } : {}),
            }
          : {})}
      />
      {days.length === 0 ? (
        <p className={styles.muted}>No attendance recorded yet.</p>
      ) : null}
    </>
  );
}
