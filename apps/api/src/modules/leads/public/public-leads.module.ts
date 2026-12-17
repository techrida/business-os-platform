import { Module } from '@nestjs/common';

import { NotifyModule } from '../../../platform/notify/notify.module';
import { LeadsModule } from '../leads.module';
import { PublicLeadsController } from './public-leads.controller';
import { PublicLeadsService } from './public-leads.service';

// Public lead route (X-S11): the company website sends leads with an API client's token. Imports LeadsModule for
// LeadIntakeService (C31) and NotifyModule for the nudge after the commit (NotifyModule is not global).
@Module({
  imports: [LeadsModule, NotifyModule],
  controllers: [PublicLeadsController],
  providers: [PublicLeadsService],
})
export class PublicLeadsModule {}
