// PO acknowledgement reminder worker module (unit S07): the hourly sweep, its processor and its schedule. Imported only
// by WorkerModule (S00 listed it), so the API process never sends reminders. TenantRunner comes from the global DbModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { NotifyModule } from '../../../../platform/notify/notify.module';
import { SettingsModule } from '../../../../platform/settings/settings.module';
import { VendorNoticesModule } from '../../vendor-notices.module';
import {
  PO_ACK_REMINDER_QUEUE,
  PoAckReminderProcessor,
  PoAckReminderScheduler,
  PoAckReminderSweeper,
} from './po-ack-reminder.sweeper';

@Module({
  imports: [
    AuditModule,
    NotifyModule,
    SettingsModule,
    VendorNoticesModule,
    BullModule.registerQueue({ name: PO_ACK_REMINDER_QUEUE }),
  ],
  providers: [PoAckReminderSweeper, PoAckReminderProcessor, PoAckReminderScheduler],
})
export class PoAckReminderWorkerModule {}
