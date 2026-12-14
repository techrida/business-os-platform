import type {
  InviteProjectManagerBody,
  PerformancePartKind,
  PerformanceReviewDto,
  ReviewProjectOptionDto,
  SaveReviewPartBody,
  SubmitReviewPartBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PerformanceCaller } from '../performance.caller';
import { PerformanceReviewsService } from './reviews.service';

@Injectable()
export class PerformanceReviewPartsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
    private readonly notify: NotifyService,
  ) {
    void this.db;
    void this.caller;
    void this.reviews;
    void this.notify;
  }

  save(
    _id: string,
    _kind: PerformancePartKind,
    _body: SaveReviewPartBody,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  submit(
    _id: string,
    _kind: PerformancePartKind,
    _body: SubmitReviewPartBody,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  invite(_id: string, _body: InviteProjectManagerBody): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  projectOptions(_id: string): Promise<ReviewProjectOptionDto[]> {
    throw new Error('not implemented');
  }
}
