import { holidayYears, leaveTypes, scoped, workCalendars } from '@bos/db';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import { and, eq } from 'drizzle-orm';

import type { SetupStep } from '../setup-step';

export const PEOPLE_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'holidays-leave-types',
    label: 'Holidays and leave types',
    href: '/settings/people/calendar',
    order: 90,
    async isDone(tx, scope) {
      const [cal] = await tx
        .select({ id: workCalendars.id })
        .from(workCalendars)
        .where(scoped(scope).where(workCalendars, eq(workCalendars.isDefault, true)))
        .limit(1);
      if (!cal) return false;

      const bsYear = bsMonthOfDay(kathmanduDateString(new Date())).bsYear;
      const published = await tx
        .select({ id: holidayYears.id })
        .from(holidayYears)
        .where(
          scoped(scope).where(
            holidayYears,
            and(
              eq(holidayYears.calendarId, cal.id),
              eq(holidayYears.bsYear, bsYear),
              eq(holidayYears.status, 'published'),
            ),
          ),
        )
        .limit(1);
      if (published.length === 0) return false;

      const active = await tx
        .select({ id: leaveTypes.id })
        .from(leaveTypes)
        .where(scoped(scope).where(leaveTypes, eq(leaveTypes.status, 'active')))
        .limit(1);
      return active.length > 0;
    },
  },
];
