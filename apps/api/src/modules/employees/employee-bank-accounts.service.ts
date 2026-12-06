// Bank accounts of an employee (P7 unit H02; AC-6): the number sealed with the field cipher (the row id as AAD) and
// shown as its last four; at most one active primary per employee. Every writer of the primary flag first locks the
// employee row, so two writers for one employee queue. A reveal is audited.
import type {
  CreateEmployeeBankAccountBody,
  EmployeeBankAccountDto,
  RevealedValueDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { EmployeesCaller } from './employees.caller';
import { EmployeesService } from './employees.service';

/** The payout destination other units read (F16, F32): the open number, for their own checked use. */
export interface EmployeePayoutAccount {
  bankAccountId: string;
  bankName: string;
  branch: string | null;
  accountName: string;
  accountNumber: string;
  last4: string;
}

@Injectable()
export class EmployeeBankAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
  ) {}

  /** The active primary account with its open number, or null. No permission check and no audit. */
  primaryAccountFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeePayoutAccount | null> {
    throw new Error('not implemented');
  }

  listFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeeBankAccountDto[]> {
    throw new Error('not implemented');
  }

  list(employeeId: string): Promise<EmployeeBankAccountDto[]> {
    throw new Error('not implemented');
  }

  create(
    employeeId: string,
    body: CreateEmployeeBankAccountBody,
    idempotencyKey: string,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  retire(
    employeeId: string,
    accountId: string,
    expectedVersion: number,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  setPrimary(
    employeeId: string,
    accountId: string,
    expectedVersion: number,
  ): Promise<EmployeeBankAccountDto> {
    throw new Error('not implemented');
  }

  reveal(employeeId: string, accountId: string): Promise<RevealedValueDto> {
    throw new Error('not implemented');
  }
}
