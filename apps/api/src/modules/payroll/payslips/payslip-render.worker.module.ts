// Payslip render worker module (P7 unit F31). Imported only by WorkerModule (F00 listed it). Builds its own DocumentsService like the purchase order render worker and imports no module with controllers, sign-in or cipher (lead ruling on worker modules).
import { BullModule } from '@nestjs/bullmq';
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { documentRenderWorkerProviders } from '../../../platform/documents/document-render-worker.providers';
import { DOCS_SCAN_QUEUE } from '../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../platform/documents/documents.service';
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
    ...documentRenderWorkerProviders({ pdfToken: PAYSLIP_RENDER_PDF, gated: false }),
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
