import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { NotifyModule } from '../../platform/notify/notify.module';
import {
  FOLLOW_UP_DUE_QUEUE,
  FollowUpDueProcessor,
  FollowUpDueScheduler,
  FollowUpDueSweeper,
} from './due-notice.sweeper';

/** Follow-up due notice jobs. Created empty by C00 so unit C31 adds no line to worker.module.ts; C31 fills it. */
@Module({
  imports: [NotifyModule, BullModule.registerQueue({ name: FOLLOW_UP_DUE_QUEUE })],
  providers: [FollowUpDueSweeper, FollowUpDueProcessor, FollowUpDueScheduler],
})
export class FollowUpDueWorkerModule {}
