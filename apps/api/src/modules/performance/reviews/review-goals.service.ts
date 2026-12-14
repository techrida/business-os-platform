import type { PerformanceGoalDto, PutReviewGoalsBody } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { PerformanceCaller } from '../performance.caller';
import { PerformanceReviewsService } from './reviews.service';

@Injectable()
export class PerformanceGoalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
  ) {
    void this.db;
    void this.caller;
    void this.reviews;
  }

  list(_id: string): Promise<PerformanceGoalDto[]> {
    throw new Error('not implemented');
  }

  put(_id: string, _body: PutReviewGoalsBody): Promise<PerformanceGoalDto[]> {
    throw new Error('not implemented');
  }
}
