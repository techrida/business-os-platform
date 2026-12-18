// Invoice render worker module (P3 unit U11): the render sweeper; its jobs run on the shared document render queue
// (DocumentRenderModule). Imported only by WorkerModule, so the API process never renders.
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
import type { RunInTx } from '../../quotations/render/quotation-render.sweeper';
import { drizzleInvoiceHeadLoader, InvoiceOwnerPolicy } from '../invoice-owner.policy';
import {
  drizzleInvoiceRenderStore,
  INVOICE_RENDER_AUDIT,
  INVOICE_RENDER_CLOCK,
  INVOICE_RENDER_DOCUMENTS,
  INVOICE_RENDER_LOGOS,
  INVOICE_RENDER_PDF,
  INVOICE_RENDER_SETTINGS,
  INVOICE_RENDER_STORE,
  INVOICE_RENDER_TX,
  InvoiceRenderSweeper,
  invoiceRenderHandler,
} from './invoice-render.sweeper';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    DocumentLogoModule,
    DocumentRenderModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }),
  ],
  providers: [
    ...documentRenderWorkerProviders({ pdfToken: INVOICE_RENDER_PDF }),
    { provide: INVOICE_RENDER_DOCUMENTS, useExisting: DocumentsService },
    { provide: INVOICE_RENDER_SETTINGS, useExisting: SettingsService },
    {
      provide: INVOICE_RENDER_STORE,
      inject: [DB],
      useFactory: (db: Db) => drizzleInvoiceRenderStore(db),
    },
    {
      provide: INVOICE_RENDER_TX,
      inject: [DB],
      useFactory:
        (db: Db): RunInTx =>
        (scope, actor, fn, options) =>
          withTx(db, scope, actor, fn, options),
    },
    { provide: INVOICE_RENDER_CLOCK, useValue: () => new Date() },
    { provide: INVOICE_RENDER_LOGOS, useExisting: DocumentLogoResolverFactory },
    { provide: INVOICE_RENDER_AUDIT, useExisting: AuditService },
    InvoiceRenderSweeper,
  ],
})
export class InvoiceRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly registry: DocumentRenderRegistry,
    private readonly sweeper: InvoiceRenderSweeper,
    private readonly tenants: TenantRunner,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(new InvoiceOwnerPolicy(drizzleInvoiceHeadLoader(this.db)));
    this.registry.register(invoiceRenderHandler(this.sweeper, this.tenants));
  }
}
