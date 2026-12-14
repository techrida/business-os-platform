import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import type { PeopleDailyStep } from '../../employees/people-daily.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';

@Injectable()
export class AdvancesDailySteps {
  constructor(
    _notify: NotifyService,
    _reporting: ReportingLineService,
  ) {}

  settlementDue(): PeopleDailyStep {
    return { key: 'advances.settlement_due', order: 70, run: this.notImplemented };
  }

  overdue(): PeopleDailyStep {
    return { key: 'advances.overdue', order: 80, run: this.notImplemented };
  }

  private readonly notImplemented = async (
    _tx: DbTransaction,
    _scope: TxScope,
    _day: string,
  ): Promise<number> => {
    throw new Error('not implemented');
  };
}
