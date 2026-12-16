// Payroll calculation worker module (P7 unit F30). Imported only by WorkerModule (F00 listed it). Imports no module
// with controllers (R-10): PayrollInputsCoreModule (H23) is People's controller-free core, never PayrollInputsModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { PayrollInputsCoreModule } from '../../payroll-inputs/payroll-inputs.core.module';
import { PayrollCalculateProcessor } from './payroll-calculate.processor';
import { PayrollCalculator } from './payroll-calculator';
import { PAYROLL_QUEUE } from './payroll.constants';

@Module({
  imports: [
    AuditModule,
    PayrollInputsCoreModule,
    BullModule.registerQueue({ name: PAYROLL_QUEUE }),
  ],
  providers: [PayrollCalculator, PayrollCalculateProcessor],
})
export class PayrollWorkerModule {}
