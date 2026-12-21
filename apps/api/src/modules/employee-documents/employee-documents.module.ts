// People lane (P7): employee documents. API side only; the worker imports EmployeeDocumentsCoreModule instead.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { EmployeeDocumentTypesController } from './employee-document-types.controller';
import { EmployeeDocumentOwnerPolicy } from './employee-document.policy';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import { EmployeeDocumentsController } from './employee-documents.controller';
import { EmployeeDocumentsCoreModule } from './employee-documents.core.module';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeDocumentsTileProvider } from './employee-documents.my-work';

@Module({
  imports: [
    EmployeeDocumentsCoreModule,
    EmployeesCoreModule,
    DocumentsModule,
    AuditModule,
    WorkSummaryModule,
  ],
  controllers: [EmployeeDocumentsController, EmployeeDocumentTypesController],
  providers: [
    EmployeeDocumentsCaller,
    EmployeeDocumentsService,
    EmployeeDocumentOwnerPolicy,
    EmployeeDocumentsTileProvider,
  ],
  exports: [EmployeeDocumentsCoreModule],
})
export class EmployeeDocumentsModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    private readonly policy: EmployeeDocumentOwnerPolicy,
    private readonly workSummary: WorkSummaryService,
    private readonly tile: EmployeeDocumentsTileProvider,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(this.policy);
    this.workSummary.registerProvider(this.tile);
  }
}
