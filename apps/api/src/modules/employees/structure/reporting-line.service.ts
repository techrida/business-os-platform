// The reporting line (P7 unit H03; ledger names/people/api.md 5d): who decides for an employee on a day.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type LineManagerSource = 'manager' | 'department_head' | 'none';
export interface LineManager {
  /** Null exactly when source is 'none'. */
  userId: string | null;
  source: LineManagerSource;
  /** Set only when source is 'manager'. */
  managerEmployeeId: string | null;
}

@Injectable()
export class ReportingLineService {
  lineManagerFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<LineManager> {
    void [tx, scope, employeeId, day];
    throw new Error('not implemented');
  }

  lineManagerForUser(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    day: string,
  ): Promise<LineManager> {
    void [tx, scope, userId, day];
    throw new Error('not implemented');
  }

  functionalManagerOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<string | null> {
    void [tx, scope, employeeId, day];
    throw new Error('not implemented');
  }

  directReportsOf(
    tx: DbTransaction,
    scope: TxScope,
    managerEmployeeId: string,
    day: string,
  ): Promise<string[]> {
    void [tx, scope, managerEmployeeId, day];
    throw new Error('not implemented');
  }

  departmentOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<string | null> {
    void [tx, scope, employeeId, day];
    throw new Error('not implemented');
  }
}
