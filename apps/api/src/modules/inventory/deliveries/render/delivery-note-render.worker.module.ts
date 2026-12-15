// Delivery notes register a handler in the shared document render worker. The shared module owns the only processor,
// queue and scheduler for every rendered document kind.
import { BullModule } from '@nestjs/bullmq';
import { ForbiddenException, Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { AuditService } from '../../../../platform/audit/audit.service';
import { CoreConfig } from '../../../../platform/config/config';
import { DB, type Db } from '../../../../platform/db/db.module';
import {
  AUDIT_PORT,
  AUTHZ_PORT,
  DOCS_SCAN_MODE,
  DOCS_SCAN_QUEUE,
} from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { DocumentsCoreModule } from '../../../../platform/documents/documents.core.module';
import { SignedLinks } from '../../../../platform/documents/signed-link';
import {
  DiskStorageAdapter,
  STORAGE_ADAPTER,
} from '../../../../platform/documents/storage.adapter';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { DocumentRenderModule } from '../../../../platform/render/document-render.module';
import { DocumentRenderRegistry } from '../../../../platform/render/document-render.registry';
import { gatedPdfRenderer, RENDER_GATE, RenderGate } from '../../../../platform/render/render-gate';
import { SettingsModule } from '../../../../platform/settings/settings.module';
import { SettingsService } from '../../../../platform/settings/settings.service';
import {
  DocumentLogoModule,
  DocumentLogoResolverFactory,
} from '../../../images/document-logo.resolver';
import { GotenbergClient } from '../../../quotations/render/gotenberg.client';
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
    DocumentsCoreModule,
    DocumentRenderModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }),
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
    { provide: DELIVERY_NOTE_RENDER_DOCUMENTS, useExisting: DocumentsService },
    { provide: DELIVERY_NOTE_RENDER_SETTINGS, useExisting: SettingsService },
    {
      provide: DELIVERY_NOTE_RENDER_STORE,
      inject: [DB],
      useFactory: (db: Db) => drizzleDeliveryNoteRenderStore(db),
    },
    {
      provide: DELIVERY_NOTE_RENDER_PDF,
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
