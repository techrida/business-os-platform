// Payroll runs service (P7 unit F30): create, calculate, submit, approve-lock, cancel, supersede and reads.
import type {
  CreatePayrollRunBody,
  PayrollExceptionDto,
  PayrollRunDetailDto,
  PayrollRunDto,
  PayrollRunListQuery,
  PayslipDetailDto,
  PayslipPageQuery,
  PayslipRowDto,
  ReasonVersionBody,
  VersionBody,
} from '@bos/contracts';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollCalculator } from './payroll-calculator';
import { PAYROLL_QUEUE } from './payroll.constants';
import { PayrollRunsCaller } from './payroll-runs.caller';

export interface PayrollRunPaymentsReader {
  /** Payslips of the run that a confirmed payout paid. F32 sets it; 0 until then. */
  paidCount(tx: DbTransaction, scope: TxScope, runId: string): Promise<number>;
}

@Injectable()
export class PayrollRunsService {
  private readonly log = new Logger(PayrollRunsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollRunsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly ledger: LedgerService,
    private readonly inputs: PayrollInputsPort,
    private readonly calculator: PayrollCalculator,
    @InjectQueue(PAYROLL_QUEUE) private readonly queue: Queue,
  ) {}

  setPaymentsReader(_reader: PayrollRunPaymentsReader): void {
    throw new Error('not implemented');
  }

  list(_query: PayrollRunListQuery): Promise<{ rows: PayrollRunDto[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  create(_body: CreatePayrollRunBody, _key: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  calculate(_id: string, _body: VersionBody, _key: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  exceptions(_id: string): Promise<PayrollExceptionDto[]> {
    throw new Error('not implemented');
  }

  payslips(
    _id: string,
    _query: PayslipPageQuery,
  ): Promise<{ rows: PayslipRowDto[]; total: number }> {
    throw new Error('not implemented');
  }

  payslip(_id: string, _payslipId: string): Promise<PayslipDetailDto> {
    throw new Error('not implemented');
  }

  submit(_id: string, _body: VersionBody, _key: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  cancel(_id: string, _body: ReasonVersionBody, _key: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  supersede(_id: string, _body: ReasonVersionBody, _key: string): Promise<PayrollRunDetailDto> {
    throw new Error('not implemented');
  }

  decide(
    _tx: DbTransaction,
    _runId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
