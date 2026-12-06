import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { DocumentTemplateFieldsController } from './document-template-fields.controller';
import { DocumentTemplatesController } from './document-templates.controller';
import { DocumentTemplatesService } from './document-templates.service';
import { templatePdfProvider } from './template-preview';

/** Document templates. Created empty by C00 so unit C11 adds no line to app.module.ts; filled by C11. */
@Module({
  imports: [AuditModule, SettingsModule],
  controllers: [DocumentTemplatesController, DocumentTemplateFieldsController],
  providers: [DocumentTemplatesService, templatePdfProvider],
  exports: [DocumentTemplatesService],
})
export class DocumentTemplatesModule {}
