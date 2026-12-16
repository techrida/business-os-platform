// Salary structures (P7 unit F29): the entity's named lists of payroll components with optional default amounts.
import type {
  SalaryStructureDto,
  SaveSalaryStructureBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { PayrollSalariesCaller } from './payroll-salaries.caller';

@Injectable()
export class SalaryStructuresService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollSalariesCaller,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  list(): Promise<SalaryStructureDto[]> {
    throw new Error('not implemented');
  }

  create(_body: SaveSalaryStructureBody, _key: string): Promise<SalaryStructureDto> {
    throw new Error('not implemented');
  }

  update(
    _id: string,
    _body: SaveSalaryStructureBody,
    _key: string,
  ): Promise<SalaryStructureDto> {
    throw new Error('not implemented');
  }
}
