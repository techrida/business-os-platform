// BillableTimeService (P7 C22): approved, billable hours of a T&M order's project with the rate each would bill at.
import { type BillableTimeDto, type BillableTimeQuery } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { SalesOrdersCaller } from '../sales-orders.caller';

@Injectable()
export class BillableTimeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SalesOrdersCaller,
  ) {}

  read(_projectId: string, _query: BillableTimeQuery): Promise<BillableTimeDto> {
    throw new Error('not implemented');
  }
}
