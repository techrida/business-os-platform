// Contract PDF render jobs. Created empty by C00 so unit C14 adds no line to worker.module.ts. Filled by C14: the
// render sweeper, its processor and its one-minute schedule. Imported only by WorkerModule, so the API never renders.
import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { documentRenderWorkerProviders } from '../../../platform/documents/document-render-worker.providers';
import { DOCS_SCAN_QUEUE } from '../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { DocumentRenderModule } from '../../../platform/render/document-render.module';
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
    ...documentRenderWorkerProviders({ pdfToken: CONTRACT_RENDER_PDF }),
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
