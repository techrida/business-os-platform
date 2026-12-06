// The work calendar services without the HTTP controller (P7 unit H09, R-50). The worker loads it through the
// leave and attendance core modules and the receivables reminders worker, so it has no controllers and imports
// nothing that needs FIELD_ENC_KEYS.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { HolidaysService } from './holidays.service';
import { WorkCalendarCaller } from './work-calendar.caller';
import { WorkCalendarService } from './work-calendar.service';

@Module({
  imports: [AuditModule],
  providers: [WorkCalendarCaller, WorkCalendarService, HolidaysService],
  exports: [WorkCalendarCaller, WorkCalendarService, HolidaysService],
})
export class WorkCalendarCoreModule {}
