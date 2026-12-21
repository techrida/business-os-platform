import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { CoreConfig } from '../../../platform/config/config';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsCoreModule } from '../../../platform/documents/documents.core.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { DocumentRenderModule } from '../../../platform/render/document-render.module';
import {
  gatedPdfRenderer,
  RENDER_GATE,
  type RenderGate,
} from '../../../platform/render/render-gate';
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

/** Contract signing jobs. Created empty by C00 so unit C16 adds no line to worker.module.ts; C16 fills it. */
@Module({
  imports: [
    AuditModule,
    DocumentsCoreModule,
    DocumentRenderModule,
    NotifyModule,
    BullModule.registerQueue({ name: CONTRACT_SIGNING_QUEUE }),
  ],
  providers: [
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
  }
}
