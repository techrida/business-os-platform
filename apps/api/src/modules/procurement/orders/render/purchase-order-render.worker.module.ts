// Purchase order render worker module (P4 unit P3b): the render sweeper; its jobs run on the shared document
// render queue (DocumentRenderModule).
// Imported only by WorkerModule, so the API process never renders.
import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { AuditService } from '../../../../platform/audit/audit.service';
import { DB, type Db } from '../../../../platform/db/db.module';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { withTx } from '../../../../platform/db/tx';
import { documentRenderWorkerProviders } from '../../../../platform/documents/document-render-worker.providers';
import { DOCS_SCAN_QUEUE } from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { DocumentRenderModule } from '../../../../platform/render/document-render.module';
import { DocumentRenderRegistry } from '../../../../platform/render/document-render.registry';
import { SettingsModule } from '../../../../platform/settings/settings.module';
import { SettingsService } from '../../../../platform/settings/settings.service';
import {
  DocumentLogoModule,
  DocumentLogoResolverFactory,
} from '../../../images/document-logo.resolver';
import type { RunInTx } from '../../../quotations/render/quotation-render.sweeper';
import {
  drizzlePurchaseOrderRenderStore,
  PO_RENDER_AUDIT,
  PO_RENDER_CLOCK,
  PO_RENDER_DOCUMENTS,
  PO_RENDER_LOGOS,
  PO_RENDER_PDF,
  PO_RENDER_SETTINGS,
  PO_RENDER_STORE,
  PO_RENDER_TX,
  PurchaseOrderRenderSweeper,
  purchaseOrderRenderHandler,
} from './purchase-order-render.sweeper';
import {
  drizzlePoVersionHeadLoader,
  PurchaseOrderVersionOwnerPolicy,
} from './purchase-order-version-owner.policy';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    DocumentLogoModule,
    DocumentRenderModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }),
  ],
  providers: [
    ...documentRenderWorkerProviders({ pdfToken: PO_RENDER_PDF }),
    { provide: PO_RENDER_DOCUMENTS, useExisting: DocumentsService },
    { provide: PO_RENDER_SETTINGS, useExisting: SettingsService },
    {
      provide: PO_RENDER_STORE,
      inject: [DB],
      useFactory: (db: Db) => drizzlePurchaseOrderRenderStore(db),
    },
    {
      provide: PO_RENDER_TX,
      inject: [DB],
      useFactory:
        (db: Db): RunInTx =>
        (scope, actor, fn, options) =>
          withTx(db, scope, actor, fn, options),
    },
    { provide: PO_RENDER_CLOCK, useValue: () => new Date() },
    { provide: PO_RENDER_LOGOS, useExisting: DocumentLogoResolverFactory },
    { provide: PO_RENDER_AUDIT, useExisting: AuditService },
    PurchaseOrderRenderSweeper,
  ],
})
export class PurchaseOrderRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly registry: DocumentRenderRegistry,
    private readonly sweeper: PurchaseOrderRenderSweeper,
    private readonly tenants: TenantRunner,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(
      new PurchaseOrderVersionOwnerPolicy(drizzlePoVersionHeadLoader(this.db)),
    );
    this.registry.register(purchaseOrderRenderHandler(this.sweeper, this.tenants));
  }
}
