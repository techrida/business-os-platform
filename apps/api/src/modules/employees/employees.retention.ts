// The employee-file retention handler (P7 unit H05): the personal columns, identifier numbers and bank account
// numbers of people who left before the cut-off. The clock starts at exit_date. Employee documents of the same class
// are H07's own handler.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { RetentionHandler } from '../people-retention/retention.ports';

@Injectable()
export class EmployeeFileRetentionHandler implements RetentionHandler {
  readonly key = 'employees.file';
  readonly dataClass = 'employee_file' as const;

  purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    void [tx, scope, cutOff];
    throw new Error('not implemented');
  }
}
