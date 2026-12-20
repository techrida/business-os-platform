// Unified parties kernel (v0.8.0, 0981): one organization master with roles, legacy aliases, shared contacts,
// contacts phones/emails and the Q-5 readiness matrix. Imports SettingsModule for NumberingService (the neutral
// PTY number). AuthzModule and the database are global. Exported for Wave 3 domain modules.
import { Module } from '@nestjs/common';

import { SettingsModule } from '../../platform/settings/settings.module';
import { PartyContactsService } from './party-contacts.service';
import { PartyReadinessService } from './party-readiness.service';
import { PartyRolesService } from './party-roles.service';
import { PartiesCaller } from './parties.caller';
import { PartiesController } from './parties.controller';
import { PartiesService } from './parties.service';

@Module({
  imports: [SettingsModule],
  controllers: [PartiesController],
  providers: [
    PartiesCaller,
    PartiesService,
    PartyRolesService,
    PartyContactsService,
    PartyReadinessService,
  ],
  exports: [PartiesService, PartyRolesService, PartyContactsService, PartyReadinessService],
})
export class PartiesModule {}
