// Billing-dates worker module (C20): the job that makes dated schedule lines billable; imported only by WorkerModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuthzModule } from '../../platform/authz/authz.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { InvoiceCaller } from '../invoices/invoice-support';
import { LedgerModule } from '../ledger/ledger.module';
import {
  BILLING_DATES_CLOCK,
  BILLING_DATES_QUEUE,
  BillingDatesProcessor,
  BillingDatesScheduler,
  BillingDatesSweeper,
} from './billing-dates.sweeper';

@Module({
  imports: [
    AuditModule,
    AuthzModule,
    LedgerModule,
    NotifyModule,
    SettingsModule,
    BullModule.registerQueue({ name: BILLING_DATES_QUEUE }),
  ],
  providers: [
    InvoiceCaller,
    InvoiceDraftingService,
    { provide: BILLING_DATES_CLOCK, useValue: () => new Date() },
    BillingDatesSweeper,
    BillingDatesProcessor,
    BillingDatesScheduler,
  ],
})
export class BillingDatesWorkerModule {}
