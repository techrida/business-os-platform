import type {
  BuildPayrollRegisterBody,
  ListPayrollRegistersQuery,
  PayrollRegisterDetailDto,
  PayrollRegisterDto,
  RegisterReopenRequestBody,
  WaivePayrollExceptionBody,
} from '@bos/contracts';
import type { PeopleVersionBodySchema } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { UserDirectory } from '../../platform/authz/user-directory';
import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { AttendancePeriodsAdminService } from '../attendance/periods/periods-admin.service';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import { PayrollInputsCaller } from './payroll-inputs.caller';
import { PayrollRegisterBuilder } from './register-builder';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

@Injectable()
export class PayrollRegistersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollInputsCaller,
    private readonly periods: AttendancePeriodsService,
    private readonly periodsAdmin: AttendancePeriodsAdminService,
    private readonly builder: PayrollRegisterBuilder,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly users: UserDirectory,
  ) {}

  list(query: ListPayrollRegistersQuery): Promise<{ items: PayrollRegisterDto[]; total: number }> {
    void query;
    throw new Error('not implemented');
  }

  detail(id: string): Promise<PayrollRegisterDetailDto> {
    void id;
    throw new Error('not implemented');
  }

  build(body: BuildPayrollRegisterBody): Promise<PayrollRegisterDetailDto> {
    void body;
    throw new Error('not implemented');
  }

  rebuild(id: string, body: PeopleVersionBody): Promise<PayrollRegisterDetailDto> {
    void id;
    void body;
    throw new Error('not implemented');
  }

  waive(exceptionId: string, body: WaivePayrollExceptionBody): Promise<PayrollRegisterDetailDto> {
    void exceptionId;
    void body;
    throw new Error('not implemented');
  }

  lock(id: string, body: PeopleVersionBody): Promise<PayrollRegisterDetailDto> {
    void id;
    void body;
    throw new Error('not implemented');
  }

  requestReopen(
    id: string,
    body: RegisterReopenRequestBody,
    idempotencyKey: string,
  ): Promise<PayrollRegisterDetailDto> {
    void id;
    void body;
    void idempotencyKey;
    throw new Error('not implemented');
  }

  /** Shared with the port and the listener: the DTO of one register, read in the caller's transaction. */
  readDetail(tx: DbTransaction, scope: TxScope, id: string): Promise<PayrollRegisterDetailDto> {
    void tx;
    void scope;
    void id;
    throw new Error('not implemented');
  }
}
