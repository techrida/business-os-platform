// The two leave steps of the people.daily job (P7 unit H11). They take tx, scope and day from PeopleDailyService and
// read no clock and no request store, so they stay worker-safe. They never throw for a business reason: a throw rolls
// back the entity's whole daily run.
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { PeopleDailyStep } from '../employees/people-daily.service';
import type { LeaveAccrualService } from './leave-accrual.service';
import type { LeaveConfigService } from './leave-config.service';
import type { LeaveYearsService } from './leave-years.service';

export function leaveAccrualStep(
  _config: LeaveConfigService,
  _accrual: LeaveAccrualService,
  _years: LeaveYearsService,
): PeopleDailyStep {
  return {
    key: 'leave.accrual',
    order: 50,
    run: (_tx: DbTransaction, _scope: TxScope, _day: string) => {
      throw new Error('not implemented');
    },
  };
}

export function leaveYearCloseStep(_years: LeaveYearsService): PeopleDailyStep {
  return {
    key: 'leave.year_close',
    order: 60,
    run: (_tx: DbTransaction, _scope: TxScope, _day: string) => {
      throw new Error('not implemented');
    },
  };
}
