// The worker module of the receivables reminders job (unit C25), imported only by WorkerModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuthzModule } from '../../../platform/authz/authz.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { WorkCalendarCoreModule } from '../../work-calendar/work-calendar.core.module';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import {
  RECEIVABLES_REMINDERS_QUEUE,
  REMINDERS_CALENDAR,
  REMINDERS_CLOCK,
  RemindersProcessor,
  RemindersScheduler,
  RemindersSweeper,
} from './reminders.sweeper';

@Module({
  imports: [
    AuditModule,
    AuthzModule,
    NotifyModule,
    WorkCalendarCoreModule,
    BullModule.registerQueue({ name: RECEIVABLES_REMINDERS_QUEUE }),
  ],
  providers: [
    { provide: REMINDERS_CALENDAR, useExisting: WorkCalendarService },
    { provide: REMINDERS_CLOCK, useValue: () => new Date() },
    RemindersSweeper,
    RemindersProcessor,
    RemindersScheduler,
  ],
})
export class RemindersWorkerModule {}
