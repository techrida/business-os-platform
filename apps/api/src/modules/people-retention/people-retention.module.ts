// People lane (P7): retention of private data. Filled by H05 (plan names/people/api.md section 2a).
import { Module } from '@nestjs/common';

import { PeopleRetentionCoreModule } from './people-retention.core.module';
import { PeopleGoLiveController } from './go-live.controller';
import { PeopleGoLiveService } from './go-live.service';
import { PeopleRetentionController } from './retention.controller';

@Module({
  imports: [PeopleRetentionCoreModule],
  controllers: [PeopleRetentionController, PeopleGoLiveController],
  providers: [PeopleGoLiveService],
  exports: [PeopleRetentionCoreModule],
})
export class PeopleRetentionModule {}
