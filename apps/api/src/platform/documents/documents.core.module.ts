// Documents kernel without HTTP (P7, H05; RESOLUTIONS-R3 R-11): DocumentsService and what it needs, no controllers.
// DocumentsModule (API) imports and re-exports it; worker modules import it directly (never DocumentsModule).
// Built from CoreConfig, which both processes have; the link secret only from AppConfig, which only the API has, so in
// the worker SignedLinks refuses to issue or accept a link.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { AuditService } from '../audit/audit.service';
import { AuthzModule } from '../authz/authz.module';
import { AuthzService } from '../authz/authz.service';
import { AppConfig, CoreConfig } from '../config/config';
import { AUDIT_PORT, AUTHZ_PORT, DOCS_SCAN_MODE, DOCS_SCAN_QUEUE } from './documents.ports';
import { DocumentsService } from './documents.service';
import { SignedLinks } from './signed-link';
import { DiskStorageAdapter, STORAGE_ADAPTER } from './storage.adapter';
import { ValkeyLinkStore } from './valkey-link-store';

@Module({
  imports: [AuthzModule, AuditModule, BullModule.registerQueue({ name: DOCS_SCAN_QUEUE })],
  providers: [
    {
      provide: STORAGE_ADAPTER,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new DiskStorageAdapter(config.FILES_ROOT),
    },
    {
      provide: ValkeyLinkStore,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new ValkeyLinkStore(config.VALKEY_URL),
    },
    {
      provide: SignedLinks,
      inject: [ValkeyLinkStore, { token: AppConfig, optional: true }],
      // DOCS_LINK_SECRET may be undefined outside production, and is always undefined in the worker (no AppConfig):
      // SignedLinks then refuses to issue or accept.
      useFactory: (store: ValkeyLinkStore, app?: AppConfig) =>
        new SignedLinks(app?.DOCS_LINK_SECRET, store),
    },
    {
      provide: DOCS_SCAN_MODE,
      inject: [CoreConfig],
      useFactory: (c: CoreConfig) => c.DOCUMENTS_SCAN_MODE,
    },
    { provide: AUTHZ_PORT, useExisting: AuthzService },
    { provide: AUDIT_PORT, useExisting: AuditService },
    DocumentsService,
  ],
  exports: [DocumentsService],
})
export class DocumentsCoreModule {}
