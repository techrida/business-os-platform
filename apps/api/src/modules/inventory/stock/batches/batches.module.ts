// Batches (P7 unit S24): the batch list.
import { Module } from '@nestjs/common';

import { SerialsModule } from '../serials/serials.module';

@Module({
  imports: [SerialsModule],
})
export class BatchesModule {}
