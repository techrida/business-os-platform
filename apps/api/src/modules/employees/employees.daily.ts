// The employee steps of the people.daily job (P7 unit H02): an exit takes effect the day after its date, and HR is
// told once about a record left incomplete for more than a week.
import type { NotifyService } from '../../platform/notify/notify.service';
import type { PeopleDailyStep } from './people-daily.service';

/** Days a backfilled or new record may stay incomplete before HR is told. */
export const RECORD_INCOMPLETE_NOTICE_DAYS = 7;

/** Key 'employees.exit', order 10. */
export function employeeExitStep(): PeopleDailyStep {
  throw new Error('not implemented');
}

/** Key 'employees.record_incomplete', order 30. */
export function employeeRecordIncompleteStep(notify: NotifyService): PeopleDailyStep {
  throw new Error('not implemented');
}
