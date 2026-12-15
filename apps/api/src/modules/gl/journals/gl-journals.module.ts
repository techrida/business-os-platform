// Finance module of modules/gl/journals (P7). Created empty by F00 and listed in AppModule; F09 fills it.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlRepostService } from '../engine/gl-repost.service';
import { GlJournalsCaller } from './gl-journals.caller';
import { GlJournalsController } from './gl-journals.controller';
import { GlJournalsService } from './gl-journals.service';

@Module({
  imports: [AuditModule, SettingsModule, GlEngineModule],
  controllers: [GlJournalsController],
  providers: [GlJournalsCaller, GlJournalsService, GlRepostService],
  exports: [GlJournalsCaller],
})
export class GlJournalsModule {}
