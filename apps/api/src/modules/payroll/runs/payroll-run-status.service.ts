// Answers People's PayrollRunStatusPort (H23): is the run that consumed a register locked? No constructor
// arguments, so People's PayrollInputsCoreModule can bind it with useClass and import no Finance module (P7 unit F30).
import { payrollRuns, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { PayrollRunStatusPort } from '../../payroll-inputs/payroll-run-status.port';

@Injectable()
export class PayrollRunStatusService implements PayrollRunStatusPort {
  async isRunLocked(tx: DbTransaction, scope: TxScope, financeRefId: string): Promise<boolean> {
    const [row] = await tx
      .select({ status: payrollRuns.status })
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, financeRefId)))
      .limit(1);
    return row?.status === 'locked' || row?.status === 'superseded';
  }
}
