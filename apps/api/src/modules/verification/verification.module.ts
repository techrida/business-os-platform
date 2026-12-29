// Verification module (P2 unit V): the KYB case of a customer. Imports what it calls: documents (the owner
// policy and the clean-scan check) and audit (domain events). AuthzModule and the database are global.
// Only AppModule imports this module: the worker has no verification jobs.
// It exports VerificationService, which the vendors module uses for the vendor KYB case.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { PartiesModule } from '../parties/parties.module';
import { VerificationCaller } from './verification.caller';
import { PortalKybController } from './portal-kyb.controller';
import { PortalKybService } from './portal-kyb.service';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';

@Module({
  imports: [DocumentsModule, AuditModule, PartiesModule],
  controllers: [VerificationController, PortalKybController],
  providers: [VerificationService, VerificationCaller, PortalKybService],
  exports: [VerificationService],
})
export class VerificationModule {}
