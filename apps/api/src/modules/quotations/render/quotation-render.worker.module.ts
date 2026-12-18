// Quotation render worker module (P2 unit R2): the render sweeper; its jobs run on the shared document render queue
// (DocumentRenderModule).
// Imported only by WorkerModule, so the API process never renders. Serves the NFR "a render can never block a
// decision": rendering runs here, after the approval has committed.
import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { withTx } from '../../../platform/db/tx';
import { documentRenderWorkerProviders } from '../../../platform/documents/document-render-worker.providers';
import { DOCS_SCAN_QUEUE } from '../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { DocumentRenderModule } from '../../../platform/render/document-render.module';
import { DocumentRenderRegistry } from '../../../platform/render/document-render.registry';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { SettingsService } from '../../../platform/settings/settings.service';
import {
  DocumentLogoModule,
  DocumentLogoResolverFactory,
} from '../../images/document-logo.resolver';
import { drizzleHeadLoader, QuotationOwnerPolicy } from '../quotation-owner.policy';
import {
  drizzleRenderStore,
  QuotationRenderSweeper,
  quotationRenderHandler,
  RENDER_AUDIT,
  RENDER_CLOCK,
  RENDER_DOCUMENTS,
  RENDER_LOGOS,
  RENDER_PDF,
  RENDER_SETTINGS,
  RENDER_STORE,
  RENDER_TX,
  type RunInTx,
} from './quotation-render.sweeper';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    DocumentLogoModule,
    DocumentRenderModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }),
  ],
  providers: [
    ...documentRenderWorkerProviders({ pdfToken: RENDER_PDF }),
    { provide: RENDER_DOCUMENTS, useExisting: DocumentsService },
    { provide: RENDER_SETTINGS, useExisting: SettingsService },
    {
      provide: RENDER_STORE,
      inject: [DB],
      useFactory: (db: Db) => drizzleRenderStore(db),
    },
    {
      provide: RENDER_TX,
      inject: [DB],
      useFactory:
        (db: Db): RunInTx =>
        (scope, actor, fn, options) =>
          withTx(db, scope, actor, fn, options),
    },
    { provide: RENDER_CLOCK, useValue: () => new Date() },
    { provide: RENDER_LOGOS, useExisting: DocumentLogoResolverFactory },
    { provide: RENDER_AUDIT, useExisting: AuditService },
    QuotationRenderSweeper,
  ],
})
export class QuotationRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly registry: DocumentRenderRegistry,
    private readonly sweeper: QuotationRenderSweeper,
    private readonly tenants: TenantRunner,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(new QuotationOwnerPolicy(drizzleHeadLoader(this.db)));
    this.registry.register(quotationRenderHandler(this.sweeper, this.tenants));
  }
}
