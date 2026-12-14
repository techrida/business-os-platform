import { employees, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { ne } from 'drizzle-orm';

import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import type { WorkCalendarChangeListener } from '../../work-calendar/work-calendar.service';
import { addDays, daysFrom } from '../shifts/shifts.rules';
import { ATTENDANCE_FIRST_RUN_DAYS } from './attendance-days.rules';

export function attendanceCalendarListener(
  clock: () => Date = () => new Date(),
): WorkCalendarChangeListener {
  return {
    key: 'attendance.recalc',
    async onCalendarChanged(tx, scope, change) {
      const today = kathmanduDateString(clock());
      const floor = addDays(today, -ATTENDANCE_FIRST_RUN_DAYS);
      const from = change.from > floor ? change.from : floor;
      const to = change.to === null || change.to > today ? today : change.to;
      if (from > to) return;
      const people = await tx
        .select({ id: employees.id, joinDate: employees.joinDate, exitDate: employees.exitDate })
        .from(employees)
        .where(scoped(scope).where(employees, ne(employees.status, 'exited')));
      const days = daysFrom(from, to);
      const pairs = people.flatMap((person) =>
        days
          .filter(
            (day) =>
              (person.joinDate === null || day >= person.joinDate) &&
              (person.exitDate === null || day <= person.exitDate),
          )
          .map((workDate) => ({ employeeId: person.id, workDate })),
      );
      await enqueueAttendanceRecalc(tx, scope, pairs, 'calendar');
    },
  };
}
