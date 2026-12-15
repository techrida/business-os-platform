// Dated payroll band tables (P7 F28; filled in Step 9).
import type { PayrollTableDto, PayrollTableListQuery, SavePayrollTableBody } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';
import { PayrollLockedCheck } from './payroll-locked-check';
import { assertPayrollConfigReader, assertPayrollConfigWriter } from './payroll-components.service';

@Injectable()
export class PayrollTablesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollConfigCaller,
    private readonly audit: AuditService,
    private readonly locked: PayrollLockedCheck,
  ) {}

  assertReader(): PayrollConfigCallerInfo {
    return assertPayrollConfigReader(this.caller);
  }

  assertWriter(): PayrollConfigCallerInfo {
    return assertPayrollConfigWriter(this.caller);
  }

  list(_query: PayrollTableListQuery): Promise<PayrollTableDto[]> {
    throw new Error('not implemented');
  }

  save(_body: SavePayrollTableBody, _key: string): Promise<PayrollTableDto> {
    throw new Error('not implemented');
  }
}
