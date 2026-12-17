// Leads module (P2 C2a): leads, their stage machine and their conversion. Imports AuditModule for the domain events,
// SettingsModule for NumberingService (the LD and DEAL numbers) and CurrencyEnabledService (a lead's currency must be
// switched on, D44), CustomersModule for CustomersService (the customer and contact a conversion creates), and
// NotifyModule for NotifyService (a lead handed to someone tells them, #22; NotifyModule is not global). AuthzModule
// (AuthzService, RoleCache) and the database are global.
// Only AppModule imports it: the worker has no lead routes.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { CustomersModule } from '../customers/customers.module';
import { LeadConvertController } from './convert/lead-convert.controller';
import { LeadConvertService } from './convert/lead-convert.service';
import { LeadDuplicatesController } from './lead-duplicates.controller';
import { LeadDuplicatesService } from './lead-duplicates.service';
import { LeadCommentSubject } from './lead.comment-subject';
import { LEAD_SEARCH } from './lead.search-provider';
import { LeadsCaller } from './leads.caller';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { LeadLostReasonsController } from './lost-reasons.controller';
import { LeadLostReasonsService } from './lost-reasons.service';
import { LeadIntakeService } from './lead-intake.service';

@Module({
  imports: [
    SearchModule,
    AuditModule,
    SettingsModule,
    CustomersModule,
    NotifyModule,
    CommentsModule,
  ],
  // LeadDuplicatesController first: its GET duplicates must register before LeadsController's GET ':id'.
  controllers: [
    LeadDuplicatesController,
    LeadsController,
    LeadLostReasonsController,
    LeadConvertController,
  ],
  providers: [
    LeadsService,
    LeadLostReasonsService,
    LeadConvertService,
    LeadsCaller,
    LeadDuplicatesService,
    LeadIntakeService,
  ],
  exports: [LeadsService, LeadLostReasonsService, LeadIntakeService, LeadsCaller],
})
export class LeadsModule implements OnModuleInit {
  constructor(
    private readonly comments: CommentsService,
    private readonly search: SearchService,
  ) {}

  onModuleInit(): void {
    this.comments.registerSubject(new LeadCommentSubject());
    this.search.registerProvider(LEAD_SEARCH);
  }
}
