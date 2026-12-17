import type { SetupStatusDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../db/db.module';
import { READ_ONLY, systemActor, withTx, type DbTransaction, type TxScope } from '../db/tx';
import { SETUP_STEPS } from './steps';
import { toSetupStatus } from './setup.rules';

@Injectable()
export class SetupService {
  constructor(@Inject(DB) private readonly db: Db) {}

  status(scope: TxScope): Promise<SetupStatusDto> {
    return withTx(
      this.db,
      scope,
      systemActor('setup-status'),
      (tx) => this.readSteps(tx, scope),
      READ_ONLY,
    );
  }

  private async readSteps(tx: DbTransaction, scope: TxScope): Promise<SetupStatusDto> {
    const results: { step: (typeof SETUP_STEPS)[number]; done: boolean }[] = [];
    for (const step of SETUP_STEPS) {
      results.push({ step, done: await step.isDone(tx, scope) });
    }
    return toSetupStatus(results);
  }
}
