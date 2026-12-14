// Worker-safe employee-document services: byte retention and expiry notices. No controller or request-scoped provider.
import './employee-documents.reach';

import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PeopleDailyService } from '../employees/people-daily.service';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import { EmployeeDocumentAccess } from './employee-document-access';
import { EmployeeDocumentTypesService } from './employee-document-types.service';
import { employeeDocumentExpiryStep } from './employee-documents.daily';
import { EmployeeDocumentsRetentionHandler } from './employee-documents.retention';

@Module({
  imports: [
    DocumentsCoreModule,
    EmployeesCoreModule,
    PeopleRetentionCoreModule,
    AuditModule,
    NotifyModule,
  ],
  providers: [
    EmployeeDocumentTypesService,
    EmployeeDocumentAccess,
    EmployeeDocumentsRetentionHandler,
  ],
  exports: [EmployeeDocumentTypesService, EmployeeDocumentAccess],
})
export class EmployeeDocumentsCoreModule implements OnModuleInit {
  constructor(
    private readonly retention: RetentionService,
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
    private readonly types: EmployeeDocumentTypesService,
    private readonly access: EmployeeDocumentAccess,
    private readonly handler: EmployeeDocumentsRetentionHandler,
  ) {}

  onModuleInit(): void {
    this.retention.registerHandler(this.handler);
    this.daily.registerStep(employeeDocumentExpiryStep(this.types, this.notify, this.access));
  }
}
