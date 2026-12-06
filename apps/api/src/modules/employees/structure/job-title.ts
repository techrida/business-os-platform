// The job title copy (P7 unit H03): user_entities.job_title follows the primary position in force.
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PeopleDailyStep } from '../people-daily.service';

/** Writes user_entities.job_title from the primary position in force on `day`; leaves it alone when there is none. Returns 1 when it wrote. */
export function syncJobTitle(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  day: string,
): Promise<number> {
  void [tx, scope, employeeId, day];
  throw new Error('not implemented');
}

/** The people.daily step 'employees.job_title' (order 20): rows whose primary position starts on `day`. */
export function employeeJobTitleStep(): PeopleDailyStep {
  return {
    key: 'employees.job_title',
    order: 20,
    run: () => {
      throw new Error('not implemented');
    },
  };
}
