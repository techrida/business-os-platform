'use client';

import type { AttendanceDayDto } from '@bos/contracts';

import type { AttendanceDayFrom, MonthChoice } from './attendance-views';

export interface MyAttendanceMonthProps {
  days: readonly AttendanceDayDto[];
  month: MonthChoice;
  from: AttendanceDayFrom;
  basePath: string;
  label: string;
  noNav?: boolean;
}

export function MyAttendanceMonth(_props: MyAttendanceMonthProps): React.JSX.Element {
  return null as unknown as React.JSX.Element;
}
