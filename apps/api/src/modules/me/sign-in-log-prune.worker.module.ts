import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import {
  SIGN_IN_LOG_PRUNE_QUEUE,
  SignInLogPruneProcessor,
  SignInLogPruneScheduler,
  SignInLogPruneSweeper,
} from './sign-in-log-prune.sweeper';

/** Sign-in log prune jobs. Created empty by C00 so unit C08 adds no line to worker.module.ts; C08 fills it. */
@Module({
  imports: [BullModule.registerQueue({ name: SIGN_IN_LOG_PRUNE_QUEUE })],
  providers: [SignInLogPruneSweeper, SignInLogPruneProcessor, SignInLogPruneScheduler],
})
export class SignInLogPruneWorkerModule {}
