// Contract PDF render jobs. Created empty by C00 so unit C14 adds no line to worker.module.ts. Filled by C14: the
// render sweeper, its processor and its one-minute schedule. Imported only by WorkerModule, so the API never renders.
//
// As the quotation render worker module does, DocumentsService is provided here and not imported through
// DocumentsModule (the HTTP side, with controllers and AppConfig the worker does not have): disk storage on
// FILES_ROOT, the scan queue as a producer, the real AuditService, links that can neither be issued nor redeemed,
// and an authz port that refuses everything (the system path asks the owner policy only). This instance registers
// ContractVersionOwnerPolicy, without which every render would be refused. ContractsModule is never imported here.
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
import { DocumentRenderModule } from '../../../platform/render/document-render.module';
import { gatedPdfRenderer, RENDER_GATE, RenderGate } from '../../../platform/render/render-gate';
import { GotenbergClient } from '../../quotations/render/gotenberg.client';
import { ContractVersionOwnerPolicy } from '../contract-document.policy';
import {
  CONTRACT_RENDER_CLOCK,
  CONTRACT_RENDER_PDF,
  CONTRACT_RENDER_QUEUE,
  ContractRenderProcessor,
  ContractRenderScheduler,
  ContractRenderSweeper,
} from './contract-render.sweeper';

@Module({
  imports: [
    AuditModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }, { name: CONTRACT_RENDER_QUEUE }),
    // For RENDER_GATE only: contract PDFs count against the same Chromium limit as the other documents.
    DocumentRenderModule,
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
      useFactory: (c: CoreConfig) => c.DOCUMENTS_SCAN_MODE,
    },
    DocumentsService,
    {
      provide: CONTRACT_RENDER_PDF,
      inject: [CoreConfig, RENDER_GATE],
      useFactory: (config: CoreConfig, gate: RenderGate) => {
        // Required in the worker's production config and defaulted elsewhere, so this is a guard, not a path.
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
    { provide: CONTRACT_RENDER_CLOCK, useValue: () => new Date() },
    ContractRenderSweeper,
    ContractRenderProcessor,
    ContractRenderScheduler,
  ],
})
export class ContractRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(new ContractVersionOwnerPolicy(this.db));
  }
}
