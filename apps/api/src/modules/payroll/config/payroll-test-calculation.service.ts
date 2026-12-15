// Dry-run payroll test calculation (P7 F28; filled in Step 9).
import type { TestCalculationBody, TestCalculationDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { PayrollComponentsService, assertPayrollConfigWriter } from './payroll-components.service';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';

@Injectable()
export class PayrollTestCalculationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollConfigCaller,
    private readonly components: PayrollComponentsService,
  ) {}

  assertWriter(): PayrollConfigCallerInfo {
    return assertPayrollConfigWriter(this.caller);
  }

  calculate(_body: TestCalculationBody): Promise<TestCalculationDto> {
    throw new Error('not implemented');
  }
}
