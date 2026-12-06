// The "Expenses" tile of My work (P7 unit H14): the caller's own claims still to finish and those submitted.
import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { ExpensesCaller } from './expenses.caller';

@Injectable()
export class ExpensesTileProvider implements MyWorkProvider {
  readonly key = 'expenses' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ExpensesCaller,
  ) {}

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}
