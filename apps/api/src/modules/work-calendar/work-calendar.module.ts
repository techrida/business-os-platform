// People lane (P7): weekends and holidays (plan names/people/api.md section 2a). The HTTP controller on top of
// WorkCalendarCoreModule; worker-loaded modules import the core module, never this one (R-10, R-50).
import { Module } from '@nestjs/common';

import { WorkCalendarController } from './work-calendar.controller';
import { WorkCalendarCoreModule } from './work-calendar.core.module';

@Module({
  imports: [WorkCalendarCoreModule],
  controllers: [WorkCalendarController],
  exports: [WorkCalendarCoreModule],
})
export class WorkCalendarModule {}
