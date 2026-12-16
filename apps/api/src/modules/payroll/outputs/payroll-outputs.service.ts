import type {
  CreatePayrollPayoutBatchBody,
  DocumentVersionDto,
  LinkSalaryProofBody,
  PayoutBatchDetailDto,
  PayrollReportDto,
  PayrollReportQuery,
  PayrollRunOutputsDto,
  SalaryProofFileBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { EmployeesService } from '../../employees/employees.service';
import { PayoutBatchesService } from '../../payouts/batches/payout-batches.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { PayrollOutputsCaller } from './payroll-outputs.caller';
import { PAYROLL_OUTPUTS_CLOCK } from './salary-payout.rules';

@Injectable()
export class PayrollOutputsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollOutputsCaller,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly payouts: PayoutsService,
    private readonly batches: PayoutBatchesService,
    private readonly employees: EmployeesService,
    private readonly bankAccounts: EmployeeBankAccountsService,
    @Optional()
    @Inject(PAYROLL_OUTPUTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  outputs(runId: string): Promise<PayrollRunOutputsDto> {
    void runId;
    void this.db;
    void this.caller;
    void this.audit;
    void this.documents;
    void this.payouts;
    void this.batches;
    void this.employees;
    void this.bankAccounts;
    void this.clock;
    return Promise.reject(new Error('not implemented'));
  }

  createPayoutBatch(
    runId: string,
    body: CreatePayrollPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    void runId;
    void body;
    void idempotencyKey;
    return Promise.reject(new Error('not implemented'));
  }

  createProofFile(
    runId: string,
    body: SalaryProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    void runId;
    void body;
    return Promise.reject(new Error('not implemented'));
  }

  receiveProofFile(
    runId: string,
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    void runId;
    void documentId;
    void versionId;
    void src;
    void contentLength;
    return Promise.reject(new Error('not implemented'));
  }

  linkProof(
    runId: string,
    body: LinkSalaryProofBody,
    idempotencyKey: string,
  ): Promise<PayrollRunOutputsDto> {
    void runId;
    void body;
    void idempotencyKey;
    return Promise.reject(new Error('not implemented'));
  }

  report(key: string, query: PayrollReportQuery): Promise<PayrollReportDto> {
    void key;
    void query;
    return Promise.reject(new Error('not implemented'));
  }
}
