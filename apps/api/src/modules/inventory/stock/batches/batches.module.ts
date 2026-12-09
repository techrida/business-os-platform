// Batches (P7 unit S24): the batch list.
import { Module } from '@nestjs/common';

import { SerialsModule } from '../serials/serials.module';
import { BatchesController } from './batches.controller';
import { BatchesReadService } from './batches-read.service';

@Module({
  imports: [SerialsModule],
  controllers: [BatchesController],
  providers: [BatchesReadService],
})
export class BatchesModule {}
