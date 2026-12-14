import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { PerformanceCaller } from './performance.caller';
import { PerformanceReviewsService } from './reviews/reviews.service';

@Injectable()
export class PerformanceTileProvider implements MyWorkProvider {
  readonly key = 'performance' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
  ) {
    void this.db;
    void this.caller;
    void this.reviews;
  }

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}
