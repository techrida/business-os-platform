// Daily finance reminders worker module (P7 unit F25). Imported only by WorkerModule (F00 listed it).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { NotifyModule } from '../../../platform/notify/notify.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { FINANCE_REMINDERS_QUEUE } from './finance-reminders.constants';
import {
  FinanceRemindersProcessor,
  FinanceRemindersScheduler,
  FinanceRemindersSweeper,
} from './finance-reminders.sweeper';

@Module({
  imports: [
    NotifyModule,
    SettingsModule,
    BullModule.registerQueue({ name: FINANCE_REMINDERS_QUEUE }),
  ],
  providers: [FinanceRemindersSweeper, FinanceRemindersProcessor, FinanceRemindersScheduler],
})
export class FinanceRemindersWorkerModule {}
