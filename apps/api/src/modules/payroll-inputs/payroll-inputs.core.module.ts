// People lane (P7 H23): the payroll-input ports Finance reads, in the API and in the worker (F30's PayrollWorkerModule
// and PayrollRunsModule import this module). No controller and no module with controllers (RESOLUTIONS-R3 R-10).
// F30 changes the PAYROLL_RUN_STATUS_PORT provider line.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { PayrollRunStatusService } from '../payroll/runs/payroll-run-status.service';
import { PayrollInputsPort } from './payroll-inputs.port';
import { PAYROLL_RUN_STATUS_PORT } from './payroll-run-status.port';

@Module({
  imports: [AuditModule],
  providers: [
    PayrollInputsPort,
    { provide: PAYROLL_RUN_STATUS_PORT, useClass: PayrollRunStatusService },
  ],
  exports: [PayrollInputsPort, PAYROLL_RUN_STATUS_PORT],
})
export class PayrollInputsCoreModule {}
