// Unified 19-column party import (v0.8.0, 0981). Imports PartiesModule for the services that create the organization,
// attach roles and save contacts inside the batch's transaction, and AuditModule for the batch events; AuthzModule
// and the database are global. Only AppModule imports this module: the worker serves no import routes.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { PartiesModule } from '../parties/parties.module';
import { PartyImportsCaller } from './party-imports.caller';
import { PartyImportsController } from './party-imports.controller';
import { PartyImportsService } from './party-imports.service';

@Module({
  imports: [AuditModule, PartiesModule],
  controllers: [PartyImportsController],
  providers: [PartyImportsService, PartyImportsCaller],
})
export class PartyImportsModule {}
