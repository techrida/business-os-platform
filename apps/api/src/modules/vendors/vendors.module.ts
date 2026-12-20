// Vendors module (P4 unit V1): the tenant-level vendor records, their contacts and their per-entity accounts.
// It imports VerificationModule (for the vendor KYB case) and AuditModule (the lifecycle events). AuthzModule and
// the database are global. VendorPartyOwnerRegistrar registers the vendor adapter with VerificationService when
// the module starts. This module also registers its comment subject and search provider with their registries.
// Only AppModule imports this module; the daily KYC expiry check is a method a worker job calls
// (VendorsService.suspendLapsedKyc), see the hand-back for the wiring.
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { PartiesModule } from '../parties/parties.module';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { VerificationModule } from '../verification/verification.module';
import { VerificationService } from '../verification/verification.service';
import { VendorCommentSubject } from './vendor.comment-subject';
import { vendorSearchProvider } from './vendor.search-provider';
import { VendorPartyOwner } from './vendor-party-owner';
import { VendorsCaller } from './vendors.caller';
import { VendorsController } from './vendors.controller';
import { VendorsService } from './vendors.service';

/** Registers the vendor comment subject and search provider; both registries throw on a duplicate. */
@Injectable()
export class VendorFrameworkRegistrar implements OnModuleInit {
  constructor(
    private readonly comments: CommentsService,
    private readonly search: SearchService,
  ) {}

  onModuleInit(): void {
    this.comments.registerSubject(new VendorCommentSubject());
    this.search.registerProvider(vendorSearchProvider);
  }
}

/** Gives VerificationService the vendor adapter; its registry throws on a second registration of the kind. */
@Injectable()
export class VendorPartyOwnerRegistrar implements OnModuleInit {
  constructor(private readonly verification: VerificationService) {}

  onModuleInit(): void {
    this.verification.registerPartyOwner(new VendorPartyOwner());
  }
}

@Module({
  imports: [
    VerificationModule,
    AuditModule,
    CommentsModule,
    SearchModule,
    PartiesModule,
    SettingsModule,
  ],
  controllers: [VendorsController],
  providers: [VendorsService, VendorsCaller, VendorPartyOwnerRegistrar, VendorFrameworkRegistrar],
  exports: [VendorsService],
})
export class VendorsModule {}
