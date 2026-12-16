// Payslip publication, "My payslips" and the payslip file route (P7 unit F31). API only: rendering runs in the
// worker (PayslipRenderWorkerModule). Registers the payslip owner policy in mode 'api', which hides every payslip
// file from the generic document routes, and the "My work" tile.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuthModule } from '../../../platform/auth/auth.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../../platform/auth/step-up';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { WorkSummaryModule } from '../../me/work-summary.module';
import { WorkSummaryService } from '../../me/work-summary.service';
import { PayrollRunsModule } from '../runs/payroll-runs.module';
import { MyPayslipsController } from './my-payslips.controller';
import { PayslipRenderNudgeModule } from './payslip-render.nudge';
import { drizzlePayslipHeadLoader, PayslipDocumentOwnerPolicy } from './payslip-owner.policy';
import { PayslipsCaller, PayslipsService } from './payslips.service';
import { PayslipsWorkProvider } from './payslips-work.provider';
import { PayslipsController } from './payslips.controller';

@Module({
  imports: [
    AuditModule,
    NotifyModule,
    DocumentsModule,
    AuthModule,
    WorkSummaryModule,
    PayrollRunsModule,
    PayslipRenderNudgeModule,
  ],
  controllers: [PayslipsController, MyPayslipsController],
  providers: [
    PayslipsCaller,
    PayslipsService,
    PayslipsWorkProvider,
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [PayslipsService],
})
export class PayslipsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly workSummary: WorkSummaryService,
    private readonly tile: PayslipsWorkProvider,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new PayslipDocumentOwnerPolicy(drizzlePayslipHeadLoader(this.db), 'api'),
    );
    this.workSummary.registerProvider(this.tile);
  }
}
