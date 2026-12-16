// Payroll calculation worker processor (P7 unit F30): computes one run's payslips in the worker.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';

import { runWithTenantScope } from '../../../platform/db/tenant-scope';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { PayrollCalculator } from './payroll-calculator';
import {
  PAYROLL_CALCULATE_JOB,
  PAYROLL_QUEUE,
  type PayrollCalculateJob,
} from './payroll.constants';

@Processor(PAYROLL_QUEUE)
export class PayrollCalculateProcessor extends WorkerHost {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly calculator: PayrollCalculator,
  ) {
    super();
  }

  async process(job: Job): Promise<'calculated' | 'skipped'> {
    if (job.name !== PAYROLL_CALCULATE_JOB) {
      throw new Error(`Unknown payroll job: ${job.name}`);
    }
    const data = job.data as PayrollCalculateJob;
    return runWithTenantScope(data.tenantId, () =>
      this.tenants.runInTenant(
        { tenantId: data.tenantId, organizationId: data.organizationId },
        {
          kind: 'user',
          id: data.actorId,
          correlationId: `payroll-calc-${job.id ?? data.payrollRunId}`,
        },
        (tx) =>
          this.calculator.calculate(
            tx,
            { tenantId: data.tenantId, organizationId: data.organizationId },
            data.payrollRunId,
          ),
      ),
    );
  }
}
