// Finance module of modules/payroll/runs (P7). Created empty by F00 and listed in AppModule; F30 fills it.
import { BullModule } from '@nestjs/bullmq';
import { fiscalPeriods, payrollRuns, scoped } from '@bos/db';
import { Module, type OnModuleInit } from '@nestjs/common';
import { and, eq, gte, inArray } from 'drizzle-orm';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPeriodsModule } from '../../gl/periods/gl-periods.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { PayrollInputsCoreModule } from '../../payroll-inputs/payroll-inputs.core.module';
import { PayrollConfigModule } from '../config/payroll-config.module';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import { PayrollCalculator } from './payroll-calculator';
import { PayrollRunLockedCheck } from './payroll-run-locked.check';
import { PayrollRunSubject } from './payroll-run.subject';
import { PayrollRunsCaller } from './payroll-runs.caller';
import { PayrollRunsController } from './payroll-runs.controller';
import { PayrollRunsService } from './payroll-runs.service';
import { PAYROLL_QUEUE } from './payroll.constants';

@Module({
  imports: [
    AuditModule,
    ApprovalsModule,
    LedgerModule,
    PayrollInputsCoreModule,
    PayrollConfigModule,
    GlPeriodsModule,
    BullModule.registerQueue({ name: PAYROLL_QUEUE }),
  ],
  controllers: [PayrollRunsController],
  providers: [PayrollRunsCaller, PayrollRunsService, PayrollCalculator, PayrollRunLockedCheck],
  exports: [PayrollRunsService],
})
export class PayrollRunsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly runs: PayrollRunsService,
    private readonly lockedDates: PayrollLockedCheck,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new PayrollRunSubject(this.runs));
    this.lockedDates.register(async (tx, scope, fromDate) => {
      const rows = await tx
        .select({ id: payrollRuns.id })
        .from(payrollRuns)
        .innerJoin(
          fiscalPeriods,
          and(
            eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
            eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
            eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
          ),
        )
        .where(
          scoped(scope).where(
            payrollRuns,
            and(
              inArray(payrollRuns.status, ['locked', 'superseded']),
              gte(fiscalPeriods.endDate, fromDate),
            ),
          ),
        )
        .limit(1);
      return rows.length > 0;
    });
  }
}
