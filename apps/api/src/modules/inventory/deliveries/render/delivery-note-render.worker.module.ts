// Delivery notes register a handler in the shared document render worker. The shared module owns the only processor,
// queue and scheduler for every rendered document kind.
import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { AuditService } from '../../../../platform/audit/audit.service';
import { DB, type Db } from '../../../../platform/db/db.module';
import { TenantRunner } from '../../../../platform/db/tenant-run';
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
import {
  DELIVERY_NOTE_RENDER_AUDIT,
  DELIVERY_NOTE_RENDER_CLOCK,
  DELIVERY_NOTE_RENDER_DOCUMENTS,
  DELIVERY_NOTE_RENDER_LOGOS,
  DELIVERY_NOTE_RENDER_PDF,
  DELIVERY_NOTE_RENDER_SETTINGS,
  DELIVERY_NOTE_RENDER_STORE,
  DeliveryNoteRenderSweeper,
  deliveryNoteRenderHandler,
  drizzleDeliveryNoteRenderStore,
} from './delivery-note-render.sweeper';
import {
  drizzleDeliveryOrderHeadLoader,
  DeliveryOrderOwnerPolicy,
} from './delivery-order-owner.policy';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    DocumentLogoModule,
    DocumentRenderModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }),
  ],
  providers: [
    ...documentRenderWorkerProviders({ pdfToken: DELIVERY_NOTE_RENDER_PDF }),
    { provide: DELIVERY_NOTE_RENDER_DOCUMENTS, useExisting: DocumentsService },
    { provide: DELIVERY_NOTE_RENDER_SETTINGS, useExisting: SettingsService },
    {
      provide: DELIVERY_NOTE_RENDER_STORE,
      inject: [DB],
      useFactory: (db: Db) => drizzleDeliveryNoteRenderStore(db),
    },
    { provide: DELIVERY_NOTE_RENDER_CLOCK, useValue: () => new Date() },
    { provide: DELIVERY_NOTE_RENDER_LOGOS, useExisting: DocumentLogoResolverFactory },
    { provide: DELIVERY_NOTE_RENDER_AUDIT, useExisting: AuditService },
    DeliveryNoteRenderSweeper,
  ],
})
export class DeliveryNoteRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly registry: DocumentRenderRegistry,
    private readonly sweeper: DeliveryNoteRenderSweeper,
    private readonly tenants: TenantRunner,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new DeliveryOrderOwnerPolicy(drizzleDeliveryOrderHeadLoader(this.db)),
    );
    this.registry.register(deliveryNoteRenderHandler(this.sweeper, this.tenants));
  }
}
