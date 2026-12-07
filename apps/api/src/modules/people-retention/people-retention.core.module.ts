// People lane (P7, H05): the retention runner without HTTP. Controller-free, so the worker may import it
// (RESOLUTIONS-R3 R-10); PeopleRetentionModule (API) and PeopleRetentionWorkerModule (worker) both import it.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { RetentionService } from './retention.service';

@Module({
  imports: [AuditModule],
  providers: [RetentionService],
  exports: [RetentionService],
})
export class PeopleRetentionCoreModule {}
