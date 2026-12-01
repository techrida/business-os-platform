// Milestones, deliverables and the customer sign-off seam (P5-U4 stream D), plus two sub-modules: shared documents
// with the PM document owner policies, and the staff side of the portal comments. Exports PmMilestonesService and,
// through the re-exported sub-module, ProjectSharedDocumentsService, both for P5-U7's portal. DELIVERY_BILLING_PORT is
// deliberately not provided here: P5-U3 implements it and the lead binds it in the wire PR; until then a billing
// sign-off fails closed. PmCaller is listed here because a provider of PmModule is not visible inside the modules it
// imports.
import { Module } from '@nestjs/common';

import { PmCaller } from '../pm.caller';
import { PmMilestonesController } from './pm-milestones.controller';
import { PmMilestonesService } from './pm-milestones.service';
import { PmPortalCommentsModule } from './portal-comments/pm-portal-comments.module';
import { PmSharedDocumentsModule } from './shared-documents/pm-shared-documents.module';

@Module({
  imports: [PmSharedDocumentsModule, PmPortalCommentsModule],
  controllers: [PmMilestonesController],
  providers: [PmMilestonesService, PmCaller],
  exports: [PmMilestonesService, PmSharedDocumentsModule, PmPortalCommentsModule],
})
export class PmMilestonesModule {}
