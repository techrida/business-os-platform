// Finance module of modules/gl/opening (P7). Created empty by F00 and listed in AppModule; F33 fills it.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { GlManualJournalsModule } from '../manual-journals/gl-manual-journals.module';
import { GlOpeningCaller } from './gl-opening.caller';
import { GlOpeningController } from './gl-opening.controller';
import { GlOpeningService } from './gl-opening.service';

@Module({
  imports: [AuditModule, LedgerModule, GlManualJournalsModule],
  controllers: [GlOpeningController],
  providers: [GlOpeningCaller, GlOpeningService],
})
export class GlOpeningModule {}
