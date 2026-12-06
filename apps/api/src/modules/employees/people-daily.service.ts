// The people.daily step registry (P7 unit H02): People units register the steps the daily job runs for each entity.
// One ops.people_job_runs row per (tenant, entity, job, day) makes a day run once; a failing step rolls the run row
// back so the next hourly tick tries the day again.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export interface PeopleDailyStep {
  key: string;
  order: number;
  run(tx: DbTransaction, scope: TxScope, day: string): Promise<number>;
}

@Injectable()
export class PeopleDailyService {
  /** Throws on a duplicate key, so a module registers its steps once, when it starts. */
  registerStep(step: PeopleDailyStep): void {
    throw new Error('not implemented');
  }

  /** Runs every step in order for one entity and Kathmandu day, once per day. */
  runFor(tx: DbTransaction, scope: TxScope, day: string): Promise<void> {
    throw new Error('not implemented');
  }
}
