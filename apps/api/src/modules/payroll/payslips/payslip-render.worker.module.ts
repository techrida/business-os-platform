// Payslip render worker module (P7 unit F31). Imported only by WorkerModule (F00 listed it). Builds its own DocumentsService like the purchase order render worker and imports no module with controllers, sign-in or cipher (lead ruling on worker modules).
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
import {
  DiskStorageAdapter,
  STORAGE_ADAPTER,
} from '../../../platform/documents/storage.adapter';
import { GotenbergClient } from '../../quotations/render/gotenberg.client';
import { drizzlePayslipHeadLoader, PayslipDocumentOwnerPolicy } from './payslip-owner.policy';
import {
  PAYSLIP_RENDER_PDF,
  PayslipRenderProcessor,
  PayslipRenderScheduler,
  PayslipRenderSweeper,
} from './payslip-render.sweeper';
import { PAYSLIP_RENDER_QUEUE } from './payslip-render.constants';

@Module({
  imports: [
    AuditModule,
    BullModule.registerQueue({ name: DOCS_SCAN_QUEUE }, { name: PAYSLIP_RENDER_QUEUE }),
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
      provide: PAYSLIP_RENDER_PDF,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => {
        // Required in the worker's production config and defaulted elsewhere, so this is a guard, not a path.
        if (config.GOTENBERG_URL === undefined) throw new Error('GOTENBERG_URL is not set');
        return new GotenbergClient(config.GOTENBERG_URL, {
          timeoutMs: config.GOTENBERG_TIMEOUT_MS,
          maxBytes: config.GOTENBERG_MAX_BYTES,
        });
      },
    },
    PayslipRenderSweeper,
    PayslipRenderProcessor,
    PayslipRenderScheduler,
  ],
})
export class PayslipRenderWorkerModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new PayslipDocumentOwnerPolicy(drizzlePayslipHeadLoader(this.db), 'worker'),
    );
  }
}
