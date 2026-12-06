// The "Leave" tile of My work (P7 unit H11): the caller's balance per active, non-private type in the leave year that
// covers today. H12 adds the "Request leave" link.
import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { LeaveBalancesService } from './leave-balances.service';
import { LeaveCaller } from './leave.caller';

@Injectable()
export class LeaveTileProvider implements MyWorkProvider {
  readonly key = 'leave' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly balances: LeaveBalancesService,
  ) {}

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}
