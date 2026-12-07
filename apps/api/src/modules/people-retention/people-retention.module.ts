// People lane (P7): retention of private data. Filled by H05 (plan names/people/api.md section 2a).
import { Module } from '@nestjs/common';

import { PeopleRetentionCoreModule } from './people-retention.core.module';
import { PeopleRetentionController } from './retention.controller';

@Module({
  imports: [PeopleRetentionCoreModule],
  controllers: [PeopleRetentionController],
  exports: [PeopleRetentionCoreModule],
})
export class PeopleRetentionModule {}
