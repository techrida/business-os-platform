// Calculates one payroll run from People's locked input register, the salaries in force and the payroll settings
// (P7 unit F30). Loads data and stores results; the component calculation itself is F28's pure calculateComponents.
import type { fiscalPeriods, payrollRuns } from '@bos/db';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';

export type PayrollRunRow = typeof payrollRuns.$inferSelect;
export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;

@Injectable()
export class PayrollCalculator {
  constructor(private readonly inputs: PayrollInputsPort) {}

  calculate(
    _tx: DbTransaction,
    _scope: TxScope,
    _runId: string,
  ): Promise<'calculated' | 'skipped'> {
    void this.inputs;
    throw new Error('not implemented');
  }

  hashNow(
    _tx: DbTransaction,
    _scope: TxScope,
    _run: PayrollRunRow,
    _period: FiscalPeriodRow,
  ): Promise<string> {
    throw new Error('not implemented');
  }
}
