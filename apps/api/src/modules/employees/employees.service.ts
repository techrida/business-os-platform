// The employee record (P7 unit H02; US-501, US-106): kept apart from the login user, so a person can be on the books
// with no login, keep their record when the login goes, and come back as a new record on rehire. Reads open a lazy
// (read-only) transaction; every query names the tenant and the entity through scoped(). The lookups for other units
// take the caller's transaction and never open their own.
import type {
  CreateEmployeeBody,
  EmployeeDto,
  EmployeeListItemDto,
  EmployeeStatusMoveBody,
  LinkEmployeeUserBody,
  ListEmployeesQuery,
  RecordEmployeeExitBody,
  RehireEmployeeBody,
  UpdateEmployeeBody,
  UpdateEmployeePersonalBody,
} from '@bos/contracts';
import type { employees } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxOptions, TxScope } from '../../platform/db/tx';
import { EmployeesCaller } from './employees.caller';

/** A read: never writes an audited row, so it does not take the tenant's audit lock (tx.ts:30-37). */
const READ_TX: TxOptions = { audit: 'lazy' };

export interface EmployeeRef {
  id: string;
  userId: string | null;
  employeeNo: string;
  displayName: string;
  status: 'onboarding' | 'active' | 'suspended' | 'exited';
  employmentType: string | null;
  gender: string | null;
  joinDate: string | null;
  exitDate: string | null;
}
export type EmployeeRow = typeof employees.$inferSelect;

@Injectable()
export class EmployeesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly audit: AuditService,
  ) {}

  // For other units and lanes (ledger api.md 4d): the caller opens the transaction.

  /** The live (not exited) record of a login in the entity, or null. */
  employeeForUser(tx: DbTransaction, scope: TxScope, userId: string): Promise<EmployeeRef | null> {
    throw new Error('not implemented');
  }

  /** As employeeForUser; 409 `no_employee_record` when there is none. */
  requireEmployeeForUser(tx: DbTransaction, scope: TxScope, userId: string): Promise<EmployeeRef> {
    throw new Error('not implemented');
  }

  /** The record by id; 404 when it is not in the entity. */
  getEmployeeRef(tx: DbTransaction, scope: TxScope, employeeId: string): Promise<EmployeeRef> {
    throw new Error('not implemented');
  }

  /** `SELECT ... FOR UPDATE` on the record (404 when missing): the per-employee mutex of the bank-account writes. */
  lockEmployee(tx: DbTransaction, scope: TxScope, employeeId: string): Promise<void> {
    throw new Error('not implemented');
  }

  // For this unit's controllers and the other two services.

  findRow(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    lock: boolean,
  ): Promise<EmployeeRow | null> {
    throw new Error('not implemented');
  }

  /** The DTO with only the field groups the caller may read (absent, not null). */
  toDto(tx: DbTransaction, principal: Principal, row: EmployeeRow): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  // Routes.

  list(query: ListEmployeesQuery): Promise<{ items: EmployeeListItemDto[]; total: number }> {
    throw new Error('not implemented');
  }

  get(id: string): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  create(body: CreateEmployeeBody, idempotencyKey: string): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  update(id: string, body: UpdateEmployeeBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  updatePersonal(id: string, body: UpdateEmployeePersonalBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  activate(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  suspend(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  resume(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  recordExit(id: string, body: RecordEmployeeExitBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  rehire(id: string, body: RehireEmployeeBody, idempotencyKey: string): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  linkUser(id: string, body: LinkEmployeeUserBody): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }

  unlinkUser(id: string, expectedVersion: number): Promise<EmployeeDto> {
    throw new Error('not implemented');
  }
}
