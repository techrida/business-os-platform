import type {
  CreatePayrollManualInputBody,
  ListPayrollManualInputsQuery,
  PayrollManualInputDto,
  UpdatePayrollManualInputBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { EmployeesService } from '../employees/employees.service';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import { PayrollInputsCaller } from './payroll-inputs.caller';
import type { PeopleVersionBodySchema } from '@bos/contracts';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

@Injectable()
export class PayrollManualInputsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollInputsCaller,
    private readonly employees: EmployeesService,
    private readonly periods: AttendancePeriodsService,
  ) {}

  list(query: ListPayrollManualInputsQuery): Promise<PayrollManualInputDto[]> {
    void query;
    throw new Error('not implemented');
  }

  create(body: CreatePayrollManualInputBody): Promise<PayrollManualInputDto> {
    void body;
    throw new Error('not implemented');
  }

  update(id: string, body: UpdatePayrollManualInputBody): Promise<PayrollManualInputDto> {
    void id;
    void body;
    throw new Error('not implemented');
  }

  approve(id: string, body: PeopleVersionBody): Promise<PayrollManualInputDto> {
    void id;
    void body;
    throw new Error('not implemented');
  }

  cancel(id: string, body: PeopleVersionBody): Promise<PayrollManualInputDto> {
    void id;
    void body;
    throw new Error('not implemented');
  }
}
