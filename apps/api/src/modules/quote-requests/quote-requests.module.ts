// Quote requests module (0984): the portal's catalog, request list and submit, and the staff review/convert routes.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { PortalQuoteRequestsController } from './portal-quote-requests.controller';
import { PortalQuoteRequestsService } from './portal-quote-requests.service';
import { QuoteRequestCaller } from './quote-requests.caller';
import { QuoteRequestsController } from './quote-requests.controller';
import { QUOTE_REQUEST_STORE, DrizzleQuoteRequestStore } from './quote-requests.store';
import { StaffQuoteRequestsService } from './staff-quote-requests.service';

@Module({
  imports: [AuditModule, NotifyModule, SettingsModule],
  controllers: [PortalQuoteRequestsController, QuoteRequestsController],
  providers: [
    PortalQuoteRequestsService,
    StaffQuoteRequestsService,
    QuoteRequestCaller,
    DrizzleQuoteRequestStore,
    { provide: QUOTE_REQUEST_STORE, useExisting: DrizzleQuoteRequestStore },
  ],
})
export class QuoteRequestsModule {}
