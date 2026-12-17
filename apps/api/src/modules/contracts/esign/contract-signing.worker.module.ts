import { BullModule } from '@nestjs/bullmq';
import { ForbiddenException, Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuditService } from '../../../platform/audit/audit.service';
import { CoreConfig } from '../../../platform/config/config';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  AUDIT_PORT,
  AUTHZ_PORT,
  DOCS_SCAN_MODE,
  DOCS_SCAN_QUEUE,
} from '../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter, STORAGE_ADAPTER } from '../../../platform/documents/storage.adapter';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { gatedPdfRenderer, RENDER_GATE, RenderGate } from '../../../platform/render/render-gate';
import { GotenbergClient } from '../../quotations/render/gotenberg.client';
import { ContractVersionOwnerPolicy } from '../contract-document.policy';
import { ContractLinksService } from '../links/contract-links.service';
import {
  CONTRACT_SIGNING_CLOCK,
  CONTRACT_SIGNING_PDF,
  CONTRACT_SIGNING_QUEUE,
  ContractSigningProcessor,
  ContractSigningScheduler,
  ContractSigningSweeper,
} from './contract-signing.sweeper';
import { CONTRACT_SIGNED_HOOK } from './esign.adapter';
import { InAppESign } from './in-app-esign';
import { ContractSignerOwnerPolicy } from './signer-owner.policy';

/** Contract signing jobs. Created empty by C00 so unit C16 adds no line to worker.module.ts; C16 fills it. */
@Module({
  imports: [
    AuditModule,
    NotifyModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }, { name: CONTRACT_SIGNING_QUEUE }),
  ],
  providers: [
    {
      provide: STORAGE_ADAPTER,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new DiskStorageAdapter(config.FILES_ROOT),
    },
    {
      provide: SignedLinks,
      useFactory: () =>
        new SignedLinks(undefined, {
          claim: () => Promise.reject(new Error('download links are not available in the worker')),
        }),
    },
    {
      provide: AUTHZ_PORT,
      useValue: {
        assert: (): never => {
          throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
        },
      },
    },
    { provide: AUDIT_PORT, useExisting: AuditService },
    {
      provide: DOCS_SCAN_MODE,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => config.DOCUMENTS_SCAN_MODE,
    },
    DocumentsService,
    {
      provide: RENDER_GATE,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new RenderGate(config.RENDER_CONCURRENCY),
    },
    {
      provide: CONTRACT_SIGNING_PDF,
      inject: [CoreConfig, RENDER_GATE],
      useFactory: (config: CoreConfig, gate: RenderGate) => {
        if (config.GOTENBERG_URL === undefined) throw new Error('GOTENBERG_URL is not set');
        return gatedPdfRenderer(
          new GotenbergClient(config.GOTENBERG_URL, {
            timeoutMs: config.GOTENBERG_TIMEOUT_MS,
            maxBytes: config.GOTENBERG_MAX_BYTES,
          }),
          gate,
        );
      },
    },
    { provide: CONTRACT_SIGNING_CLOCK, useValue: () => new Date() },
    InAppESign,
    ContractLinksService,
    { provide: CONTRACT_SIGNED_HOOK, useExisting: ContractLinksService },
    ContractSigningSweeper,
    ContractSigningProcessor,
    ContractSigningScheduler,
  ],
})
export class ContractSigningWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(new ContractVersionOwnerPolicy(this.db));
    this.documents.registerOwner(new ContractSignerOwnerPolicy(this.db));
  }
}
